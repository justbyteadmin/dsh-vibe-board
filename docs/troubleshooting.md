# Troubleshooting

Practical diagnosis for the documented workflow. Setup steps: [installation.md](installation.md). Every setting and default: [configuration.md](configuration.md). Component layout: [architecture.md](architecture.md). Gates and the Pull loop: [pull-and-verification.md](pull-and-verification.md). Bundled skills: [skills.md](skills.md). The canonical user guide is the [root README](../README.md).

## Baseline and support stance

- The documented baseline is **DeepSeek Harness (DSH)**, **Obsidian with Bases**, **Git**, and **Node 24 LTS** + npm. If the board misbehaves, first confirm you are on this baseline.
- **Cross-platform**: the documented commands are shell-neutral (git/npm/node). CI tests them on Windows, macOS, and Linux with Node 24; Node 22 is additionally tested on Linux (ubuntu-latest) only.
- The project is **provided as-is** under the MIT license: no warranty, no SLA, no support guarantee. See [Limitations and support](#limitations-and-support) below.

## The plugin does not load, or the vibeboard_* tools do not appear

Work through these in order:

1. **Build first.** The bundle must be built before DSH can load it: run `npm run build` (then `npm run typecheck` and `npm test`) from the clone root.
2. **Add the bundle.** In DSH, open **Plugins -> Add plugin** and pick the absolute path to this repository's `packages/dsh-plugin` directory. Or, from a fresh DSH session, ask the agent to run `plugin_manager` `install_bundle` on that path. Installing leaves the plugin **Off**: click **Enable now** in the Installed dialog, or the **Enable** button on the **Ticket board** row, and wait for **Running**. Details: [installation.md](installation.md).
3. **Start a new session.** A session opened before the install does not see the bundle. Restart DSH (or start a fresh session) after adding the bundle or changing configuration/environment variables.
4. **Check the vault configuration.** The bundle registers as `@local/dsh-vibeboard-obsidian:board` with no pinned `vaultPath`, so the vault path comes from your configuration, environment, or the default (next section). A wrong or unusable vault path does not stop the plugin from loading, but the board will not work as expected.
5. **Open the Ticket board panel** in the DSH sidebar. If the panel still does not appear, re-check steps 1-3 and confirm the plugin row is enabled in DSH's plugin list.

## Which vault is being used (vault path precedence)

The vault path resolves in this order; the first non-empty value wins:

1. `vaultPath` in the plugin row configuration,
2. the `VIBEBOARD_VAULT_PATH` environment variable,
3. `<home>/Vibeboard-DSH` (the default, created on demand).

Empty or whitespace-only values are ignored at every level. The plugin reads `process.env` when the plugin is applied, so environment-variable changes take effect only after a DSH restart and a new session.

If the board appears empty or writes land somewhere unexpected:

- Confirm which of the three levels is actually set (row config wins over the environment variable, which wins over the default).
- Use a **dedicated local Obsidian vault** for this project. Never point `vaultPath` at another application's live vault, an existing personal Obsidian vault, or a network/cloud folder another tool may touch.
- The vault must be openable in **Obsidian with Bases**: the generated `Board Overview.base` and per-project `Board.base` files are viewed in Obsidian, not in DSH.

## Runtime and lock files stay outside the vault

Runtime state, locks, backups, and archives live in the **DSH-local runtime directory**, outside the vault - by default `<DSH home>/vibeboard-obsidian`, where `<DSH home>` is the trimmed `DSH_HOME` environment variable or `<home>/.dsh` when it is unset. Override it with the `runtimeDir` config key or the `VIBEBOARD_RUNTIME_DIR` environment variable.

Why they stay outside: `runtime.json` is machine-local orchestration state (the active Pull, session pointers) that is meaningless on another machine; lockfiles are transient coordination artifacts; backups and archives are not board content. Keeping them out keeps the vault pure, editable, and sync-safe. Details: [configuration.md](configuration.md).

If you find stray `runtime.json`, `locks/`, or `archive/` inside your vault, something is pointing `runtimeDir` at the vault; fix the setting and restart DSH. A stale lock is reclaimed after 30 seconds, so a crashed write does not block the board forever.

## Legacy board migration (optional)

When migrating from the old JSON board:

- The legacy board path resolves from `legacyBoardPath` (row config), the `VIBEBOARD_LEGACY_BOARD` environment variable, or the default `<DSH home>/vibeboard/board.json`.
- When the old board exists **and the vault is empty**, the first-run panel offers **Preview migration** with project/sprint/ticket/task/log/pull counts.
- Migration is one-time: it copies the old board to `<runtimeDir>/archive/legacy-board-<timestamp>.json` before writing anything to the vault, refuses a non-empty vault, and never overwrites existing notes.
- The old `board.json` is untouched until you explicitly migrate; afterwards it remains only a migration source and rollback backup. An active legacy Pull is recorded as cancelled because old sessions are not resumed across the migration.
- No banner? Check that `legacyBoardPath` points at an existing `board.json` and that the vault is empty (apart from `Board Overview.base`).

## Pull states and errors

- **One Pull at a time.** Only one Pull can be active or paused; a second start fails with `PULL_ACTIVE`. Finish or cancel the current run first.
- **Start failures:** `PULL_BLOCKED` when every open task in scope is blocked; `PULL_EMPTY` when the scope has no open tasks; `PULL_WORKSPACE` when no registered workspace matches the project's repo path (there is no silent fallback - choose a workspace explicitly); `PULL_MODEL` for an unavailable model.
- **Pause codes:** a run pauses with a typed error instead of looping: `PULL_FAILED` (opening the next session or sending its prompt failed), `VAULT_INVALID` (the vault could not be read - malformed notes, conflict copies, partial saves), `PULL_SESSION_MISSING` (the recorded session is gone), `PULL_STALLED` (no board progress for over 2 hours), `PULL_BUDGET_EXCEEDED` (the run has been going over 12 hours), `PULL_RETRY_CAP` (a task or its verifier was already opened 3 times in this Pull), `PULL_VERIFY_FAILED` (the verifier failed the task), `PULL_SESSION_STOPPED` (Stop session ended the current session). Full table: [pull-and-verification.md](pull-and-verification.md).
- **Cancel vs Stop session:** **Cancel** stops scheduling new sessions only - the current DSH session keeps running. **Stop session** asks DSH to cancel the current session and pauses the Pull.
- **Resume/retry:** continues a paused run. It re-attaches to a live session when one exists; otherwise it opens one fresh session for the same open task. When the recorded session is missing (`PULL_SESSION_MISSING`, including after a restart), Resume creates one fresh session for that same open task. A resume from `PULL_RETRY_CAP` clears that task's attempt counter, granting exactly one more attempt.
- **Verifier failures:** when a closed task has an applicable task-level `Verify` or is the ticket's final task with a ticket-level `Verify`, a `fail` verdict reopens the task and pauses the Pull with `PULL_VERIFY_FAILED`; Resume then opens a fresh worker session for the reopened task. The ticket-level gate is not checked at intermediate tasks. Verdicts are recorded only by `vibeboard_verify` from a fresh verifier session, and the verifier's actor must differ from the ticket claimant (self-sign-off is rejected).

## Closing a task requires the four-line handoff delta

Agent-driven task completion (`vibeboard_update` with `isDone: true` from a session) requires a four-line delta:

```text
Changed: what changed, in which files and behaviour
Contracts: which contracts or interfaces it touched (or an explicit empty answer)
Verified: how it was verified - the command and its result; cite the commit SHA when the project repoPath is a git repository
Next/Caveats: what comes next, risks, or known gaps
```

- The close is rejected with `VALIDATION_ERROR` when a label is missing (`Changed`, `Contracts`, `Verified`, `Next/Caveats`; the legacy `Deviations` label is also accepted) or when an answer is placeholder filler ("done", "tbd", "looks good", ...).
- The `Verified` line must state how the work was verified; when the project's `repoPath` is a git repository, it must cite the commit SHA of the committed work.
- **Human completions need no delta:** a task ticked in Obsidian is recorded with actor `human` (`Completed <task> in Obsidian`), and closing or reopening tasks through the sidebar follows the same human path. Only agent tool completions are delta-gated.

## Blocked tasks and overrides

- Moving a blocked ticket into `in_progress`, `in_review`, or `done` is refused with `UPSTREAM_BLOCKED` until its upstream blockers complete. Pull skips blocked tasks in board order; if every open task in scope is blocked, the run waits for blockers.
- Linking blockers is guarded: a cycle is refused with `CYCLE_DETECTED`; a cross-project link with `CROSS_PROJECT_DEPENDENCY`.
- **Overrides are explicit and logged:** `forceOverride` bypasses the upstream gate only with a `forceOverrideReason` of at least 20 characters naming who approved and why. Never override a blocker without explicit user approval.

## Obsidian edits and the vault watcher

- The plugin polls the vault about every 2 seconds. Valid edits made in Obsidian (checkboxes, status, title, priority) update the sidebar view and can advance an active Pull.
- A task ticked in Obsidian is logged as `Completed <task> in Obsidian` with actor `human`; if it was the last open task, the ticket becomes `done`. No handoff delta is needed for these.
- Malformed notes, sync conflict copies, or partial saves pause an active Pull (`VAULT_INVALID`) instead of guessing. Conflict copies are detected by filename and are never modified.
- If an Obsidian edit seems ignored: wait about 2 seconds, confirm the note is valid Markdown/YAML, and check the ticket's Activity Log for system entries.

## Skills do not appear (/grill-me, /handoff)

- Run `npm run install:skills` from the clone root: it copies both skill folders from the repository's `skills/` directory into `<DSH home>/skills` (or `<home>/.dsh/skills` when `DSH_HOME` is unset) and is idempotent. The new-session check is in [skills/README.md](../skills/README.md).
- DSH loads skills at session start: start a **new** session and confirm `/grill-me` and `/handoff` appear.
- The skills are optional workflow dependencies: the plugin loads and all `vibeboard_*` tools work without them, and `/handoff` degrades to Markdown output when no board tool is present. Details: [skills.md](skills.md).

## Limitations and support

- **Cross-platform.** Install, build, and verification commands are shell-neutral and CI-tested on Windows, macOS, and Linux with Node 24; Node 22 is additionally tested on Linux (ubuntu-latest) only.
- **Local-only.** Board data lives in your configured vault and the DSH-local runtime directory. There is no telemetry, analytics, cloud sync, or hosting; nothing is sent off your machine by this project.
- **Dependencies.** DSH with local bundle support, Obsidian with Bases, Git, and Node 24 LTS + npm form the CI-tested baseline on Windows, macOS, and Linux (Node 22 additionally on Linux). The plugin package depends only on the two workspace packages (`@vibeboard/shared`, `@vibeboard/vault-store`), which depend only on Zod.
- **Provided as-is.** MIT license, no warranty of any kind, no SLA, and no support guarantee. Issue responses and fixes are best-effort.
- **Where to get help.** Open an issue in the repository with a minimal reproduction using fictional data. Never include private data (see [CONTRIBUTING.md](../CONTRIBUTING.md)); report vulnerabilities privately per [SECURITY.md](../SECURITY.md), never in public issues.
