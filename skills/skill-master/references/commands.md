# Skill Master CLI Reference

Binary: `sm` (alias of `skill-master`). Every command below can be run as `sm <command>`.

## Global behavior

- **Global flags:** `--json` (structured stdout for supported commands), `--help` / `-h` (prints the global help only, even after a subcommand), `--version` / `-v` (prints `skill-master <version>`), `--home <dir>` (overrides the home directory used for both `~/.skill-master/` state and agent skill directories — useful for sandboxed testing).
- **Exit codes:** `0` success · `1` operation failed, blocked, or missing targets · `2` usage error (unknown flag, missing positional, invalid value).
- **Flags are parsed globally:** a documented flag is accepted by every command and silently ignored where unused (for example `sm stash demo --yes` does nothing with `--yes`). Use only the flags listed for a command.
- **`--json` purity:** supported commands write JSON to stdout only; progress and human messages go to stderr. Some error paths (missing arguments, invalid repo, skill not found, unknown flags, etc.) still print plain text to stderr without JSON even with `--json`; branch on the exit code and read stderr.
- **No per-command help:** `sm <command> --help` prints the same global help as `sm --help`. This file is the reference for flags and behavior.
- **State directory:** `~/.skill-master/` holds `registry.json`, `stash/` + `stash-manifest.json`, `snapshots/`, `telemetry-cache.json`, `update-cache.json`, `config.json`, and logs. Do not edit these files or agent skill directories directly.

## Read-only commands (safe to run without confirmation)

| Command | Flags | JSON output | Notes |
|---|---|---|---|
| `sm help` | — | none | Global help text. |
| `sm --version` / `sm -v` | — | none | Prints `skill-master <version>`. There is no `version` subcommand. |
| `sm agents` | `[--all] [--json]` | `{ agents, configPath }` | Lists discovered agent providers and their skill directories. `--all` also lists undetected providers. |
| `sm list` | `[--status active\|stashed\|all] [--agent <id,id>] [--json]` | array of skill records | Default `--status all`. Records include `name`, `description`, `owner`, `visibility`, `activeAgents`, `stashedAgents`, `instances`, `source`, `defects`. |
| `sm snapshots` | `[skill] [--json]` | array of snapshot records | Lists snapshots in `~/.skill-master/snapshots/`; copy index is included for multi-copy skills. |
| `sm check` | `[name...] [--json]` | `{ results, unknown }` | Release-first with automatic `main` fallback. Updates the update cache only. `results[].status` is `update-available`, `up-to-date`, `local-modified`, `local-dev-repo`, `app-bundled`, `untracked`, or `error`. |
| `sm diff <name>` (alias: `preview`) | `[--json]` | preview object | File-level diff and incremental risk findings for added/changed files plus `staleDays`. Read-only. |
| `sm discover` | `[name...] [-i\|--interactive] [--json]` | array of discovery results | Read-only without `-i`. `-i` prompts interactively and writes registry bindings for confirmed choices. `-i` is ignored when `--json` is set. |
| `sm doctor` | `[--json] [--strict]` | `ScanReport` | Read-only diagnostics. Exit `1` when HIGH defects exist; `--strict` also fails on MEDIUM. |
| `sm telemetry` (alias: `usage`) | `[--days <1-3650>] [--json]` | `{ summary, skills }` | Scans local agent logs only (writes the telemetry cache). Default 30 days. |
| `sm ui` | `[--port <n>] [--no-open]` | none | Starts the local Web workbench on `127.0.0.1:4789` (default) and blocks until Ctrl+C. |

`doctor --fix` without `--yes` is also a safe preview (see below).

## Write commands (preview first, then explicit user confirmation)

| Command | Flags | Preview mechanism | CLI-side gate | JSON output |
|---|---|---|---|---|
| `sm update <name...>` | `[--force] [--dry-run] [--yes] [--json]` | `sm diff <name>` (better) or `--dry-run` | Writes low-risk updates immediately; blocks HIGH-risk/new-script unless `--yes`; blocks local edits unless `--force`. Creates pre-update snapshots. | `{ results, missing, errors }`; `ApplyUpdateResult` has `skill`, `updated`, `snapshotPaths`, `copiesUpdated`, `filesWritten`, `filesDeleted`, `preservedConfigs`, `riskHigh`, `newScriptsCount`, `blockedByRisk`, `message`. |
| `sm update <owner/repo>` | same | `sm diff <name>` per expanded skill | Expands the suite and behaves like named targets (low-risk updates apply without `--yes`). | same |
| `sm update --all` | `[--force] [--dry-run] [--yes] [--json]` | Without `--yes` it is preview-only; `--yes` applies. | `--yes` acknowledges HIGH-risk/new-script items in the batch. | `{ results, missing, errors }` (empty arrays when nothing needs updating) |
| `sm stash <name...>` (alias: `disable`) | `[--agent <id,id>] [--dry-run] [--json]` | `--dry-run` | **Writes immediately** without `--dry-run`. Moves the skill to `~/.skill-master/stash/` (Junction: unlinks only, target preserved). | `{ results, missing, errors }`; exit `1` if any missing/errors. |
| `sm unstash <name...>` (aliases: `pop`, `enable`) | `[--agent <id,id>] [--dry-run] [--json]` | `--dry-run` | **Writes immediately** without `--dry-run`. Restores to the original agent directory. | `{ results, missing, errors }` |
| `sm sync <name>` | `--to <id,id> [--from <id>] [--dry-run] [--json]` | `--dry-run` | **Writes immediately** without `--dry-run`. Copies into other agent dirs, never overwrites existing copies. Does not use `--agent`. | `SyncCopyPlan` (`candidates`, `source`, `targets`, `error`) |
| `sm rollback <snapshot-id>` | `[--yes] [--dry-run] [--json]` | `--dry-run` shows the restore/delete plan | Non-TTY refuses without `--yes`; TTY prompts `[y/N]`; `--json` without `--yes` returns `{ ok: false, error, plan }` and exit `1`. Creates a pre-rollback safety snapshot. | `{ ok, dryRun, plan }` (dry-run) · `{ ok, result }` (applied) |
| `sm doctor --fix` | `[--yes] [--json]` | Without `--yes` previews only | `--fix --yes` snapshots each affected directory first, then fixes safe defects (BOM, case-only filename collisions) and refreshes baseline hashes. | Preview: `{ fixable, applied: false }` · Apply: `{ dryRun, results, defectsHigh, defectsMedium }` |
| `sm install <owner/repo\|url>` | `[--name <skill>] [--subpath <dir>] [--agent <id,id>] [--yes] [--overwrite] [--json]` | Omit `--yes`: preflight preview only (overlap warnings, risk findings, SKILL.md preview, lint warnings). There is no `--dry-run` flag. | `--yes` installs single-source + Junction/symlink to targets. `--overwrite` replaces an existing skill (snapshot first). Default targets are detected agents that already have skills. | Preview object (e.g. `skillName`, `repo`, `subpath`, `fileCount`, `hasScripts`, `overlaps`, `risks`, `lintWarnings`, `remoteCommitFullSha`) or install result (`installed`, `message`, ...). |
| `sm bind <name> <owner/repo\|url>` | `[--subpath <dir>] [--branch <branch>] [--json]` | None — confirm repo/subpath/branch first (use `sm discover` to choose). | **Writes `registry.json` immediately**; does not modify skill directories. Auto-detects subpath via GitHub unless `--subpath` is passed. | `{ ok, binding, previousBinding }` on success; error paths are plain stderr. |
| `sm unbind <name>` | `[--json]` | None | **Writes `registry.json` immediately.** | `{ ok, skill, previousBinding }` |
| `sm channel <name> <stable\|main>` | `[--json]` | None | **Writes `registry.json` immediately.** Exit `1` if the skill does not exist (no phantom binding is created). | `{ ok, binding }` or `{ ok: false, error }` |

## Known caveats

- **CLI-side gates are inconsistent:** only `rollback`, `doctor --fix`, `install`, `update --all` (without `--yes` preview), and HIGH-risk/new-script `update` stop for confirmation or `--yes`. Everything else above writes immediately — the preview + confirmation protocol in `SKILL.md` is the safety layer.
- **`update <name>` and `update <owner/repo>` apply low-risk updates without `--yes`.** Always show `sm diff` first.
- **`update --dry-run`** reports planned file counts without writing; exit code `0`.
- **`rollback` interactive abort** exits `1` ("Aborted. Nothing restored.").
- **`doctor --fix` preview** exits `0` even when HIGH defects exist, while plain `doctor --json` exits `1` for the same report.
- **`sync --dry-run`** may exit `0` with no `error` set when the source copy is missing or ambiguous; inspect the returned plan.
- **`bind --json` and `update --json` progress text** ("Scanning ...", "Auto-detected subpath ...", `[INFO]` preview notice, `[SUITE] Expanded ...`) is written to stderr; stdout is JSON only.
- **`update --all --json`** with nothing to update prints `{ "results": [], "missing": [], "errors": [] }` and exits `0`; if any update check fails, the failures are listed in `errors` and the exit code is `1`.
- **Error paths under `--json`** (missing args, invalid repo, part of `bind`, not-found targets) are plain text on stderr, not JSON; use exit codes `1`/`2`.
- **`ui`** has mutating API endpoints under the same origin, but launching it is a user-facing action; prefer the CLI for writes.
