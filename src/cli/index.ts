#!/usr/bin/env node
import { exec } from "node:child_process";

// Silence Node 22 experimental SQLite warning so global `skill-master` / `sm` needs no --no-warnings flag
const _origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: unknown, ...args: unknown[]) => {
  const msg = typeof warning === "string" ? warning : (warning as { message?: string })?.message ?? "";
  if (msg.includes("SQLite is an experimental")) return;
  return (_origEmitWarning as (...a: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

import type { AgentId, UpdateChannel } from "../types.js";
import { computeSkillContentHash } from "../core/hash.js";
import { ALL_AGENTS, getRuntimePaths } from "../core/paths.js";
import { scanWorkspace } from "../core/scanner.js";
import { bindUserSource, parseGithubInput, setSkillChannel, unbindUserSource } from "../core/sources.js";
import { disableSkill, enableSkill } from "../core/standby.js";
import { applySkillUpdate, checkUpdates, detectSkillSubpathInRepo } from "../core/updater.js";
import { startWebServer } from "../server/api.js";

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function parseAgentsFlag(raw?: string | boolean): AgentId[] | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const list = raw
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x): x is AgentId => ALL_AGENTS.includes(x as AgentId));
  return list.length > 0 ? list : undefined;
}

function printBanner(): void {
  console.log(`
  ┌──────────────────────────────────────────────────────────┐
  │  Skill Master  v0.1.0  (alias: sm)                       │
  │  Cross-Agent Skill Workbench · Standby · Safe Updater    │
  └──────────────────────────────────────────────────────────┘`);
}

function printHelp(): void {
  printBanner();
  console.log(`
Usage:
  skill-master ui [--port 4789] [--no-open]   (or: sm ui)
      Launch the local Web workbench (127.0.0.1 only, exits on Ctrl+C)

  skill-master doctor [--json]                (or: sm doctor)
      Run runtime reliability & cross-agent diff diagnostics

  skill-master list [--status active|standby|all] [--agent agents|claude|codex|gemini]
      List all active & standby skills with owner, visibility, and source

  skill-master disable <name...> [--agent claude,agents] [--dry-run]
      Disable skill(s) into ~/.skill-master/standby/ (non-destructive, Junction-safe)

  skill-master enable <name...> [--agent claude,agents] [--dry-run]
      Re-enable skill(s) from standby back to their exact original agent directory

  skill-master bind <name> <owner/repo> [--subpath dir] [--branch main]
      Bind an upstream GitHub repository to an untracked skill

  skill-master channel <name> <stable|main>
      Switch a skill between Release-first (stable) and default branch (main)

  skill-master check [name...] [--json]       (or: sm check)
      Check upstream updates (Release-first with automatic main fallback)

  skill-master update <name|owner/repo|--all> [--force] [--dry-run]
      Safely update a skill, an entire suite (owner/repo), or all available updates
`.trim());
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] ?? "help";
  const rest = positional.slice(1);
  const paths = getRuntimePaths(typeof flags.home === "string" ? flags.home : undefined);
  const asJson = Boolean(flags.json);
  const dryRun = Boolean(flags["dry-run"]);

  switch (cmd) {
    case "help":
    case "-h":
    case "--help":
      printHelp();
      return;

    case "doctor": {
      const report = scanWorkspace(paths);
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      const s = report.summary;
      console.log(`\n=== Skill Master Doctor (${report.scannedAt}) ===`);
      console.log(
        `Skills: ${s.totalUnique} unique (${s.activeUnique} active, ${s.standbyOnlyUnique} standby-only)`
      );
      console.log(
        `By Agent (active): agents=${s.byAgentActive.agents}, claude=${s.byAgentActive.claude}, codex=${s.byAgentActive.codex}, gemini=${s.byAgentActive.gemini}`
      );
      console.log(
        `Visibility (active): auto=${s.autoDiscoverable}, slash-only=${s.slashOnly}`
      );
      console.log(
        `Sources: ${s.trackedSources} tracked, ${s.untrackedSources} untracked`
      );
      console.log(
        `Defects: HIGH=${s.defectsHigh}, MEDIUM=${s.defectsMedium}, LOW=${s.defectsLow}`
      );

      if (report.defects.length > 0) {
        console.log("\n--- Runtime Defects ---");
        for (const d of report.defects) {
          console.log(`  [${d.severity}] ${d.skill} (${d.agent}) — ${d.detail}`);
          console.log(`         -> ${d.suggestion}`);
        }
      } else {
        console.log("\n[OK] Zero runtime defects detected.");
      }

      if (report.diffs.length > 0) {
        console.log("\n--- Cross-Agent Physical Duplicates ---");
        for (const df of report.diffs) {
          console.log(
            `  [${df.category}] ${df.name}: ${df.agentsA.join(",")} vs ${df.agentsB.join(",")} — ${df.summary}`
          );
        }
      }
      return;
    }

    case "list": {
      const report = scanWorkspace(paths);
      const statusFilter = typeof flags.status === "string" ? flags.status : "all";
      const agentFilter = typeof flags.agent === "string" ? (flags.agent as AgentId) : undefined;
      let list = report.skills;
      if (statusFilter === "active") list = list.filter((s) => s.activeAgents.length > 0);
      if (statusFilter === "standby") list = list.filter((s) => s.standbyAgents.length > 0);
      if (agentFilter) {
        list = list.filter(
          (s) => s.activeAgents.includes(agentFilter) || s.standbyAgents.includes(agentFilter)
        );
      }
      if (asJson) {
        console.log(JSON.stringify(list, null, 2));
        return;
      }
      console.log(
        `${"SKILL".padEnd(30)} ${"ACTIVE".padEnd(18)} ${"STANDBY".padEnd(14)} ${"VIS".padEnd(11)} ${"OWNER".padEnd(15)} SOURCE`
      );
      console.log("-".repeat(110));
      for (const sk of list) {
        const src = sk.source.repo
          ? `${sk.source.repo}${sk.source.subpath ? "/" + sk.source.subpath : ""}`
          : sk.source.provider === "local-repo"
            ? "(local git)"
            : "-";
        console.log(
          `${sk.name.padEnd(30)} ${(sk.activeAgents.join(",") || "-").padEnd(18)} ${(sk.standbyAgents.join(",") || "-").padEnd(14)} ${sk.visibility.padEnd(11)} ${sk.owner.padEnd(15)} ${src}`
        );
      }
      console.log(`\nTotal shown: ${list.length}`);
      return;
    }

    case "disable": {
      if (rest.length === 0) {
        console.error("Usage: skill-master disable <name...> [--agent claude,agents] [--dry-run]");
        process.exitCode = 1;
        return;
      }
      const agents = parseAgentsFlag(flags.agent);
      for (const name of rest) {
        const res = disableSkill(paths, name, agents, dryRun);
        if (res.length === 0) {
          console.log(`[NONE] ${name} not found in active agent directories.`);
        } else {
          for (const r of res) console.log(`[${r.action.toUpperCase()}] ${r.skill}: ${r.detail}`);
        }
      }
      return;
    }

    case "enable": {
      if (rest.length === 0) {
        console.error("Usage: skill-master enable <name...> [--agent claude,agents] [--dry-run]");
        process.exitCode = 1;
        return;
      }
      const agents = parseAgentsFlag(flags.agent);
      for (const name of rest) {
        const res = enableSkill(paths, name, agents, dryRun);
        if (res.length === 0) {
          console.log(`[NONE] ${name} not found in standby drawer.`);
        } else {
          for (const r of res) console.log(`[${r.action.toUpperCase()}] ${r.skill}: ${r.detail}`);
        }
      }
      return;
    }

    case "bind": {
      const [skillName, repoInput] = rest;
      if (!skillName || !repoInput) {
        console.error("Usage: skill-master bind <skill-name> <owner/repo|url> [--subpath dir] [--branch main]");
        process.exitCode = 1;
        return;
      }
      const parsed = parseGithubInput(repoInput);
      if (!parsed.repo) {
        console.error(`Invalid GitHub repository: ${repoInput}`);
        process.exitCode = 1;
        return;
      }
      const branch = typeof flags.branch === "string" ? flags.branch : undefined;
      let subpath = typeof flags.subpath === "string" ? flags.subpath : (parsed.subpath ?? "");
      if (flags.subpath === undefined && !parsed.subpath) {
        console.log(`Scanning ${parsed.repo} for "${skillName}"...`);
        const detected = await detectSkillSubpathInRepo(parsed.repo, skillName, branch);
        if (detected.matchedSubpath !== null) {
          subpath = detected.matchedSubpath;
          console.log(`Auto-detected subpath: ${subpath || "(repo root)"} [${detected.reason}]`);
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
      const report = scanWorkspace(paths);
      const found = report.skills.find((s) => s.name === skillName);
      const realDir = found?.instances.find((i) => i.realPath)?.realPath;
      const baseHash = realDir ? computeSkillContentHash(realDir) : undefined;
      const binding = bindUserSource(paths, skillName, parsed.repo, subpath, branch, baseHash);
      console.log(`Bound ${skillName} -> ${binding.repo}${binding.subpath ? "/" + binding.subpath : " (root)"} (baseHash=${baseHash ?? "none"})`);
      return;
    }

    case "unbind": {
      const [skillName] = rest;
      if (!skillName) {
        console.error("Usage: skill-master unbind <skill-name>");
        process.exitCode = 1;
        return;
      }
      const ok = unbindUserSource(paths, skillName);
      console.log(ok ? `Unbound ${skillName}` : `No custom binding found for ${skillName}`);
      return;
    }

    case "channel": {
      const [skillName, ch] = rest;
      if (!skillName || (ch !== "stable" && ch !== "main")) {
        console.error("Usage: skill-master channel <skill-name> <stable|main>");
        process.exitCode = 1;
        return;
      }
      setSkillChannel(paths, skillName, ch as UpdateChannel);
      console.log(`Set update channel for ${skillName} -> ${ch}`);
      return;
    }

    case "check": {
      const report = scanWorkspace(paths);
      const results = await checkUpdates(report.skills, paths, rest);
      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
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
          console.log(
            `  [UPDATE] ${r.name.padEnd(28)} ${track.padEnd(10)} ${r.source.repo ?? r.source.url ?? ""} (${verStr})${copies}`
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
      return;
    }

    case "update": {
      const updateAll = Boolean(flags.all);
      const force = Boolean(flags.force);
      if (!updateAll && rest.length === 0) {
        console.error("Usage: skill-master update <name...> | --all [--force] [--dry-run]");
        process.exitCode = 1;
        return;
      }
      const report = scanWorkspace(paths);
      let targetNames: string[] = [];
      if (updateAll) {
        const checks = await checkUpdates(report.skills, paths);
        targetNames = checks.filter((c) => c.status === "update-available").map((c) => c.name);
        if (targetNames.length === 0) {
          console.log("All tracked skills are already up to date.");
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
              console.log(`[MISSING] No skills found for suite repo: ${arg}`);
            } else {
              console.log(`[SUITE] Expanded ${arg} -> ${suiteMatches.length} skills`);
              targetNames.push(...suiteMatches);
            }
          } else {
            targetNames.push(arg);
          }
        }
      }
      for (const name of targetNames) {
        const sk = report.skills.find((s) => s.name === name);
        if (!sk) {
          console.log(`[MISSING] Skill not found: ${name}`);
          continue;
        }
        const res = await applySkillUpdate(sk, paths, { force, dryRun });
        console.log(`[${res.updated ? "UPDATED" : "INFO"}] ${res.skill}: ${res.message}`);
        if (res.snapshotPaths.length > 0) console.log(`         snapshot(s): ${res.snapshotPaths.join(", ")}`);
        if (res.preservedConfigs.length > 0) {
          console.log(`         preserved: ${res.preservedConfigs.join(", ")}`);
        }
      }
      return;
    }

    case "ui": {
      const port = typeof flags.port === "string" ? Number(flags.port) : 4789;
      const { url } = await startWebServer(paths, port);
      printBanner();
      console.log(`  Workbench URL : ${url}`);
      console.log(`  Standby Vault : ${paths.standbyDir}`);
      console.log(`  Stop Server   : Press Ctrl+C (zero background daemon)\n`);
      if (!flags["no-open"] && process.platform === "win32") {
        exec(`start "" "${url}"`);
      }
      return;
    }

    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Error:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
