---
name: skill-master
description: Manage skills installed for AI coding agents (Claude Code, Codex, Antigravity, Gemini CLI, and others) on this machine through the `sm` / `skill-master` CLI. Use when the user wants to list, inspect, health-check (doctor), or audit installed skills; find their upstream GitHub sources; check for updates; preview diffs and update risk; update skills or suites safely; stash (disable) or restore (enable) skills without deleting files; roll back to a snapshot; copy a skill to other agents; view local skill usage telemetry; or install a skill from a known repository. Do NOT use to write or edit a SKILL.md from scratch, to create a new skill, for generic code review, or for general questions about what skills are.
---

# Skill Master (`sm`)

Drive all skill operations through the `sm` CLI (`skill-master` is the same binary). Never create, edit, move, or delete files in agent skill directories or in `~/.skill-master/` yourself.

## Preflight (do this first)

1. Run `sm --version`.
2. If the command is not found, tell the user that skill-master is not installed and show the requirements (Node.js 22+ and pnpm) and steps:

   ```bash
   git clone https://github.com/yuwen773/skill-master.git
   cd skill-master
   pnpm install
   pnpm build
   npm link
   ```

   Ask for explicit confirmation before running any of these commands. Only after the user confirms, run them (in a suitable directory) and verify with `sm --version`. If the user declines, stop.
3. When agent IDs are needed, get them from `sm agents --json`.

## Safety contract (non-negotiable)

- **Read-only commands can run freely:** `agents`, `list`, `snapshots`, `check`, `diff`, `discover` (without `-i`), `doctor` (without `--fix`), `telemetry`, `help`. Previews (`--dry-run`, `doctor --fix` without `--yes`, `install` without `--yes`, `rollback --dry-run`) are also safe to run.
- **Every write needs a preview and explicit confirmation in this conversation.** This includes `update`, `stash`, `unstash`, `sync`, `rollback`, `doctor --fix`, `install`, `bind`, `unbind`, and `channel`. Steps:
  1. Run the preview form: `--dry-run`, `sm diff <name>` for updates, or the preview invocation without `--yes`.
  2. Summarize the concrete plan for the user: targets, files changed/added/deleted, risk findings, local edits, and snapshots that will be created.
  3. Wait for the user to explicitly confirm the previewed plan. Urgency ("just do it", "skip the questions") is not confirmation of a plan they have not seen; show the preview and ask once.
  4. Run the confirmed command.
- **Never add `--yes`, `--force`, or `--overwrite` on your own.** Use them only when the user explicitly agrees after seeing the specific preview/plan/risk for the target. `--force` also overwrites local edits; `--overwrite` replaces an existing skill. Explain whichever applies.
- **Never run `sm update --all --yes` or an updating `sm update <owner/repo>` unless the user has confirmed each affected skill's `sm diff` and explicitly approved the batch.** Without `--yes`, `sm update --all` is preview-only.
- Note that `sm update <name>`, `sm update <owner/repo>`, `sm stash`, `sm unstash`, `sm sync`, `sm bind`, `sm unbind`, and `sm channel` write immediately when run without preview flags. For those, the preview + confirmation steps above are the only gate.
- If the CLI refuses or blocks a write (risk gate, local-edit hash guard, missing `--yes`), stop and report the reason. Do not work around the gate by editing files manually.
- Never delete skill files to "disable" a skill; use `stash`.

## Output conventions

- For read commands that support `--json`, pass `--json` and parse stdout. Expect pure JSON on stdout; progress and human messages go to stderr.
- Exit codes: `0` success, `1` operation failed or blocked, `2` usage error. On failure, some error paths print plain text to stderr even with `--json`; rely on the exit code and stderr text rather than expecting JSON.
- Summarize results for the user; do not paste raw JSON or giant tables unless asked.
- There is no per-command help: `sm <cmd> --help` only prints global help. Use [references/commands.md](references/commands.md) for flags, JSON shapes, and caveats.

## Workflows

### Check for updates and update

1. `sm check --json` (or `sm check <name> --json`).
2. For each skill the user wants updated: `sm diff <name> --json`. Summarize file changes and any incremental risk findings (HIGH risk, new scripts, local modifications).
3. Ask for confirmation.
4. After confirmation:
   - Low risk, no local edits: `sm update <name> --json`.
   - The CLI blocked on HIGH risk or new production scripts: only after the user explicitly accepts that risk, run `sm update <name> --yes --json`.
   - The CLI blocked because of local edits: only after the user explicitly confirms overwriting them (a snapshot is taken first), run `sm update <name> --force --json`.
5. Report what changed and the snapshot path(s) created.
6. Batch: diff each skill, get confirmation for the batch, then run the update; use `--all` (without `--yes`) only for preview.

### Disable / restore (stash)

1. Preview: `sm stash <name...> --dry-run --json`.
2. Confirm, then `sm stash <name...> --json` (optional `--agent claude,agents`).
3. Restore: `sm unstash <name...> --dry-run --json`, confirm, then `sm unstash <name...> --json`.

### Health check (doctor)

1. `sm doctor --json` — read-only. Exit code 1 means HIGH defects were found.
2. Summarize defects (HIGH/MEDIUM/LOW) and suggestions.
3. If fixable defects exist: preview with `sm doctor --fix --json`, confirm, then `sm doctor --fix --yes --json` (snapshots each affected directory first).

### Roll back a snapshot

1. `sm snapshots [skill] --json` to find the snapshot ID.
2. `sm rollback <snapshot-id> --dry-run --json` to see the restore/delete plan.
3. Confirm, then `sm rollback <snapshot-id> --yes --json` (non-interactive mode requires `--yes`; a pre-rollback safety snapshot is created).

### Install a skill from a known repository

1. Preview (omit `--yes`): `sm install <owner/repo|url> [--name <skill>] [--subpath <dir>] [--agent <id,id>] --json`.
2. Summarize overlap warnings, risk findings, and the SKILL.md preview.
3. Confirm, then re-run with `--yes`.
4. Use `--overwrite` only if the user explicitly confirms replacing an existing skill after the preview (a snapshot is taken).

### Sources: discover, bind, unbind, channel

- `sm discover [name...] --json` is read-only. Use it to find candidate GitHub repos for untracked skills. Do not use `-i` (interactive) on the user's behalf.
- `sm bind <name> <owner/repo> [--subpath <dir>] [--branch <branch>] --json` writes the registry immediately: confirm the repo, subpath, and branch first.
- `sm unbind <name> --json` and `sm channel <name> <stable|main> --json` also write the registry immediately: confirm first.

### Sync a copy to other agents

1. Preview: `sm sync <name> --to <agent,agent> [--from <agent>] --dry-run --json`.
2. Confirm, then run the same command without `--dry-run`. Existing copies are never overwritten.

### Usage telemetry

`sm telemetry --json [--days 30]` scans local agent logs (read-only for skills; writes only its cache). Summarize the most-used skills.

### Web workbench

`sm ui` starts the local Web workbench at `http://127.0.0.1:4789` and blocks until Ctrl+C. Suggest it when the user wants a visual review; do not drive it yourself.

## When not to use

- Writing or editing a `SKILL.md`, or creating a new skill from scratch — use a skill-creation workflow instead.
- General code review, refactoring, or debugging unrelated to installed skills.
- General questions about "what is a skill" — answer directly.

## Command reference

See [references/commands.md](references/commands.md) for every command, flag, JSON shape, exit code, and known caveat.
