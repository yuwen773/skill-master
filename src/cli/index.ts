#!/usr/bin/env node
import { exec } from "node:child_process";
import readline from "node:readline/promises";

// Silence Node 22 experimental SQLite warning so global `skill-master` / `sm` needs no --no-warnings flag
const _origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: unknown, ...args: unknown[]) => {
  const msg = typeof warning === "string" ? warning : (warning as { message?: string })?.message ?? "";
  if (msg.includes("SQLite is an experimental")) return;
  return (_origEmitWarning as (...a: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

import type { AgentId, UpdateChannel } from "../types.js";
import { previewSkillUpdate } from "../core/diff-preview.js";
import { discoverSkillsBatch, needsSourceBinding } from "../core/discovery.js";
import { computeSkillContentHash } from "../core/hash.js";
import { installSkillFromGitHub, previewSkillInstall } from "../core/installer.js";
import { ALL_AGENTS, getRuntimePaths } from "../core/paths.js";
import { scanWorkspace } from "../core/scanner.js";
import { listSnapshots, rollbackSkillSnapshot } from "../core/snapshots.js";
import { bindUserSource, parseGithubInput, setSkillChannel, unbindUserSource } from "../core/sources.js";
import { stashSkill, unstashSkill } from "../core/stash.js";
import { refreshLocalTelemetry } from "../core/telemetry.js";
import { applySkillUpdate, checkUpdates, detectSkillSubpathInRepo } from "../core/updater.js";
import { startWebServer } from "../server/api.js";

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-i") {
      flags.interactive = true;
    } else if (a.startsWith("--")) {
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
  const color = Boolean(process.stdout.isTTY);
  const indigo = color ? "\x1b[38;2;91;108;255m" : "";
  const peach = color ? "\x1b[38;2;255;158;138m" : "";
  const bold = color ? "\x1b[1m" : "";
  const dim = color ? "\x1b[2m" : "";
  const reset = color ? "\x1b[0m" : "";

  console.log(`
  ${indigo}╭──────────────────────────────────────────────────────────╮${reset}
  ${indigo}│${reset}  ${peach}✦${reset} ${bold}Skill Master${reset}  ${dim}v0.1.0  (alias: sm)${reset}                     ${indigo}│${reset}
  ${indigo}│${reset}  ${dim}Cross-Agent Workbench · Stash · Diff · Doctor · Heatmap${reset} ${indigo}│${reset}
  ${indigo}╰──────────────────────────────────────────────────────────╯${reset}`);
}

function printHelp(): void {
  printBanner();
  console.log(`
Usage:
  skill-master ui [--port 4789] [--no-open]   (or: sm ui)
      Launch the local Web workbench (127.0.0.1 only, exits on Ctrl+C)

  skill-master doctor [--json]                (or: sm doctor)
      Run runtime reliability & cross-agent diff diagnostics

  skill-master list [--status active|stashed|all] [--agent agents|claude|codex|gemini]
      List all active & stashed skills with owner, visibility, and source

  skill-master stash <name...> [--agent claude,agents] [--dry-run]   (alias: disable)
      Stash skill(s) into ~/.skill-master/stash/ (non-destructive, Junction-safe)

  skill-master unstash <name...> [--agent claude,agents] [--dry-run] (aliases: pop, enable)
      Restore stashed skill(s) back to their exact original agent directory

  skill-master discover [name...] [--interactive|-i] [--json]  (or: sm discover)
      Discover candidate GitHub sources (skills.sh + SkillHub + local clues + GitHub)
      Read-only by default; pass -i to interactively confirm and bind candidates

  skill-master bind <name> <owner/repo> [--subpath dir] [--branch main]
      Bind an upstream GitHub repository to an untracked skill

  skill-master channel <name> <stable|main>
      Switch a skill between Release-first (stable) and default branch (main)

  skill-master check [name...] [--json]       (or: sm check)
      Check upstream updates (Release-first with automatic main fallback)

  skill-master diff <name> [--json]           (alias: preview)
      Preview file-level update Diff & incremental risk highlights (read-only)

  skill-master update <name|owner/repo|--all> [--force] [--dry-run]
      Safely update a skill, an entire suite (owner/repo), or all available updates

  skill-master snapshots [skill] [--json]
      List rollback snapshots stored in ~/.skill-master/snapshots/

  skill-master rollback <snapshot-id>
      Safely restore a skill from a snapshot (creates a pre-rollback safety backup)

  skill-master telemetry [--days 30] [--json] (alias: usage)
      Scan local Claude/Codex/Antigravity logs (100% local, incremental cache) for 30d skill hits

  skill-master install <owner/repo|url> [--name skill] [--subpath dir] [--agent agents,claude] [--yes]
      Pre-flight overlap & risk preview; pass --yes to confirm single-source Junction install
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
        `Skills: ${s.totalUnique} unique (${s.activeUnique} active, ${s.stashedOnlyUnique} stashed-only)`
      );
      console.log(
        `By Agent (active): agents=${s.byAgentActive.agents}, claude=${s.byAgentActive.claude}, codex=${s.byAgentActive.codex}, gemini=${s.byAgentActive.gemini}`
      );
      const activeScripted = report.skills.filter((sk) => sk.activeAgents.length > 0 && sk.hasScripts).length;
      const activeDocOnly = s.activeUnique - activeScripted;
      console.log(
        `Visibility (active): auto=${s.autoDiscoverable}, slash-only=${s.slashOnly} | Capabilities: scripted=${activeScripted}, doc-only=${activeDocOnly}`
      );
      console.log(
        `Sources: ${s.trackedSources} tracked, ${s.untrackedSources} untracked`
      );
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
      return;
    }

    case "list": {
      const report = scanWorkspace(paths);
      const statusFilter = typeof flags.status === "string" ? flags.status : "all";
      const agentFilter = typeof flags.agent === "string" ? (flags.agent as AgentId) : undefined;
      let list = report.skills;
      if (statusFilter === "active") list = list.filter((s) => s.activeAgents.length > 0);
      if (statusFilter === "stashed" || statusFilter === "standby") {
        list = list.filter((s) => s.stashedAgents.length > 0);
      }
      if (agentFilter) {
        list = list.filter(
          (s) => s.activeAgents.includes(agentFilter) || s.stashedAgents.includes(agentFilter)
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
    case "disable": {
      if (rest.length === 0) {
        console.error("Usage: skill-master stash <name...> [--agent claude,agents] [--dry-run]");
        process.exitCode = 1;
        return;
      }
      const agents = parseAgentsFlag(flags.agent);
      for (const name of rest) {
        const res = stashSkill(paths, name, agents, dryRun);
        if (res.length === 0) {
          console.log(`[NONE] ${name} not found in active agent directories.`);
        } else {
          for (const r of res) console.log(`[${r.action.toUpperCase()}] ${r.skill}: ${r.detail}`);
        }
      }
      return;
    }

    case "unstash":
    case "pop":
    case "enable": {
      if (rest.length === 0) {
        console.error("Usage: skill-master unstash <name...> [--agent claude,agents] [--dry-run]");
        process.exitCode = 1;
        return;
      }
      const agents = parseAgentsFlag(flags.agent);
      for (const name of rest) {
        const res = unstashSkill(paths, name, agents, dryRun);
        if (res.length === 0) {
          console.log(`[NONE] ${name} not found in stash vault.`);
        } else {
          for (const r of res) console.log(`[${r.action.toUpperCase()}] ${r.skill}: ${r.detail}`);
        }
      }
      return;
    }

    case "discover": {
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
          const sk = report.skills.find((s) => s.name === r.skill);
          const realDir = sk?.instances.find((i) => i.realPath)?.realPath;
          const baseHash = realDir ? computeSkillContentHash(realDir) : undefined;
          let subpath = chosen.subpath ?? "";
          if (!chosen.subpathVerified) {
            const det = await detectSkillSubpathInRepo(chosen.repo, r.skill);
            if (det.matchedSubpath !== null) subpath = det.matchedSubpath;
          }
          bindUserSource(paths, r.skill, chosen.repo, subpath, undefined, baseHash);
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
      return;
    }

    case "diff":
    case "preview": {
      const [skillName] = rest;
      if (!skillName) {
        console.error("Usage: skill-master diff <skill-name> [--json]");
        process.exitCode = 1;
        return;
      }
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
        `${"SNAPSHOT ID".padEnd(46)} ${"SKILL".padEnd(22)} ${"REASON".padEnd(13)} ${"VERSION".padEnd(18)} FILES`
      );
      console.log("-".repeat(108));
      for (const s of snaps) {
        const ver = s.fromVersion
          ? `${s.fromVersion}${s.toVersion ? " -> " + s.toVersion : ""}`
          : "-";
        console.log(
          `${s.id.padEnd(46)} ${s.skill.padEnd(22)} ${s.reason.padEnd(13)} ${ver.padEnd(18)} ${s.fileCount}`
        );
      }
      console.log(`\nTotal: ${snaps.length}. Rollback with: sm rollback <snapshot-id>`);
      return;
    }

    case "rollback": {
      const [snapshotId] = rest;
      if (!snapshotId) {
        console.error("Usage: skill-master rollback <snapshot-id>");
        process.exitCode = 1;
        return;
      }
      const report = scanWorkspace(paths);
      const targetSnap = listSnapshots(paths).find((s) => s.id === snapshotId);
      const currentSkill = targetSnap
        ? report.skills.find((s) => s.name === targetSnap.skill)
        : undefined;
      const res = rollbackSkillSnapshot(paths, snapshotId, currentSkill);
      if (!res.restored) {
        console.error(`[ERROR] ${res.message}`);
        process.exitCode = 1;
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
      const days = typeof flags.days === "string" ? Math.max(1, Number(flags.days) || 30) : 30;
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
          "Usage: skill-master install <owner/repo|url> [--name skill] [--subpath dir] [--agent agents,claude] [--yes] [--overwrite]"
        );
        process.exitCode = 1;
        return;
      }
      const report = scanWorkspace(paths);
      const nameHint = typeof flags.name === "string" ? flags.name : undefined;
      const subpathHint = typeof flags.subpath === "string" ? flags.subpath : undefined;
      const agents = parseAgentsFlag(flags.agent) ?? ["agents"];
      const confirmed = Boolean(flags.yes);
      const overwrite = Boolean(flags.overwrite);

      const preview = await previewSkillInstall(repoArg, nameHint, report.skills, subpathHint);
      if (asJson && !confirmed) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }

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
      });
      if (!res.installed) {
        console.error(`[BLOCKED] ${res.message}`);
        process.exitCode = 1;
        return;
      }
      console.log(`\n[INSTALLED] ${res.message}`);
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
      console.log(`  Stash Vault   : ${paths.stashDir}`);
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
