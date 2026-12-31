# Ticketboard for DeepSeek Harness — Obsidian edition

This package rebuilds the native DeepSeek Harness Ticketboard on top of a dedicated local Obsidian vault. It keeps the DSH sidebar, the ten `vibeboard_*` tools, and fresh-session Pull orchestration (one task per session, whole-ticket and whole-sprint pulls, model/workspace choice, pause/resume/cancel, independent verifier sessions between tasks), while storing every project, sprint, ticket, task, blocker, handoff delta, and activity log as Obsidian Markdown/YAML with Bases views.

## What changed from the JSON board

- Board state now lives in the Obsidian vault (config `vaultPath` → `VIBEBOARD_VAULT_PATH` → `<home>/Vibeboard-DSH`), not in `%DSH_HOME%\vibeboard\board.json`.
- `board.json` is only a migration source. The first-run panel offers a preview and an explicit one-time migration; a backup is written under the DSH-local runtime directory before anything is written to the vault.
- Active Pull state and session pointers live in `%DSH_HOME%\vibeboard-obsidian\runtime.json`, outside the vault. Completed/cancelled runs and migrated Pull history are archived in the same DSH-local area.
- The vault is read and written through the shared `@vibeboard/shared` and `@vibeboard/vault-store` packages, including the Obsidian serializers, Bases files, external lockfiles/backups, Windows retry handling, and conflict-copy protection.
- The native DSH sidebar remains the control plane. A two-second vault watcher picks up valid edits made in Obsidian; malformed notes or partial saves pause an active Pull instead of guessing.

## Workspace

```text
packages/shared        Shared Zod schemas, handoff parser, blocker/cycle utilities
packages/vault-store   Obsidian vault engine (YAML/Markdown/Bases, fs-safe I/O, store operations)
packages/dsh-plugin    Native DSH Host/Client plugin, migration, Pull orchestrator, tests
```

```bash
npm install
npm run build
npm run typecheck
npm test
```

## Configuration

The bundle patch (`cordis.patch.yml`) inserts `@local/dsh-vibeboard-obsidian` with no vault config of its own; set the vault with row config or the matching environment variable. Placeholder-only examples live in [examples/vibeboard.config.example.yml](../../examples/vibeboard.config.example.yml) and `.env.example`:

```yaml
config:
  vaultPath: '<absolute path to your dedicated Obsidian vault>'
```

Optional row config values:

- `vaultPath` — the dedicated Obsidian vault (resolution: explicit `vaultPath` → env `VIBEBOARD_VAULT_PATH` → `<home>/Vibeboard-DSH`).
- `runtimeDir` — DSH-local runtime, locks, backups, and archives (default `%DSH_HOME%/vibeboard-obsidian`; env `VIBEBOARD_RUNTIME_DIR`).
- `legacyBoardPath` — old JSON board to migrate from (default `%DSH_HOME%/vibeboard/board.json`; env `VIBEBOARD_LEGACY_BOARD`).

Never point `vaultPath` at another application's live vault or `runtimeDir` at its config directory; this plugin needs its own dedicated vault.

## Installing and cutover

This workspace is a local DSH bundle. Add this repository's `packages/dsh-plugin` directory by absolute path through **Plugins → Add plugin** (or `plugin_manager` `install_bundle` from a fresh DSH session). The old `@local/dsh-vibeboard` plugin should stay disabled; its `board.json` is untouched until you explicitly migrate, and remains as a rollback backup afterwards.

After enabling, open **Ticket board** in the sidebar. If the old board exists and the vault is empty, a **Preview migration** banner shows the project/sprint/ticket/task/log/pull counts. Confirm **Migrate to Obsidian**. The migration:

- copies the old board to `<runtimeDir>/archive/legacy-board-<timestamp>.json`;
- writes projects, sprints, tickets, tasks, 4-line handoff deltas, Context budgets, and ticket activity logs as vault notes;
- writes board-level legacy log entries to `<project>/Legacy Activity Log.md`;
- archives 9 legacy Pull runs under `<runtimeDir>/archive/legacy-pulls-<timestamp>.json`; an active legacy Pull is recorded as cancelled because old sessions are never resumed across the migration;
- refuses to run against a non-empty vault and never overwrites existing notes.

Open your configured vault path (`<home>/Vibeboard-DSH` by default) separately in Obsidian. `Board Overview.base` and each project's `Board.base` provide the Bases views.

## Tools

The native DSH tool names stay compatible with the handoff skill and Pull prompts. Ten tools are registered:

- `vibeboard_board` — board summary, including active/paused Pull state.
- `vibeboard_metrics` — read-only factory metrics derived from the vault's existing TicketLog/task timestamps: per project and per ticket type, lead time, first-pass yield, rework rate, human-intervention rate, plus pull pause/error counts, live plus a baseline from the legacy migration archives. Optional `project` filter (key, slug, or name); omit for all projects. Strictly read-only — no event store, no vault writes.
- `vibeboard_import` — parse handoff Markdown into a project/sprint, upserting by title; also accepts `repoPath` for a new project.
- `vibeboard_spec` — hydrated ticket/task prompt, including Context budgets and upstream deltas.
- `vibeboard_update` — claim/release, status, sprint move, add task, task completion/reopen, handoff delta, note, explicit blocker override. Agent-driven task completion requires a four-line `Changed / Contracts / Verified / Next/Caveats` delta (the legacy `Deviations` label is also accepted).
- `vibeboard_verify` — record an independent verifier's `pass`/`fail` verdict, with required `evidence`, on one closed task that already carries a saved handoff delta. The `actor` must differ from the ticket claimant, so worker self-sign-off is rejected; the verdict persists on the task as `verifiedBy`/`verifyVerdict`/`verifyEvidence` and writes a `Verify:` system log on the ticket. Verdicts are recorded by a fresh-context verifier session, never by the worker.
- `vibeboard_blocker` — link/unlink dependencies with cycle and cross-project guards.
- `vibeboard_sprint` — create/rename/complete/delete; complete refuses open tasks; deleting tickets with a sprint requires `confirmName` equal to the sprint name.
- `vibeboard_project` — create/rename/delete; deleting a project requires `confirmName` equal to its exact display name and removes the whole project folder (sprints, tickets, tasks, logs, attachments). A Pull belonging to that project is cancelled and recorded in runtime history.
- `vibeboard_pull` — `options`, `start`, `cancel`, `resume`, `retry`, `stop-session`.

Context budgets from the handoff `Context:` label are preserved as a `## Context` custom section and hydrated into prompts; this is an additive extension to the vault schema.

Together these tools form the factory loop: `vibeboard_metrics` measures the line (read-only), the definition-of-ready gate keeps only ready-eligible tickets in `ready`, `vibeboard_verify` records the independent verdict fields on closed tasks, and the Pull verifier station documented below consumes those verdicts between tasks.

### Definition-of-ready gate

A ticket is ready-eligible when its `Verify` field is non-empty and it carries at least one non-empty contract; `spike` and `docs` tickets are exempt. The gate is enforced only on transitions into `ready`, never on other status moves, and a ticket that is already `ready` is never re-checked or demoted:

- `vibeboard_update` with `status: "ready"` on a non-eligible ticket throws `VALIDATION_ERROR` naming the missing fields (`verify`, `contracts`) before any write; the rejected transition changes nothing.
- `vibeboard_import` with `targetStatus: "ready"` (the default when omitted) never fails on the gate: a non-eligible ticket is demoted to `backlog` instead, and a `DoR gate: missing <fields>` system log naming the same fields is appended to the ticket. Imports targeting `backlog` are not gated.
- Non-DoR tickets already `in_progress` are unaffected: claiming, non-ready status moves, and task closure all work; the gate still fires on any transition back into `ready`, and moving out of `ready` is never gated.

## Deleting projects and sprints in the panel

The Ticket board toolbar stays visible even when the selected project has no tickets, so an empty sprint or a project whose tickets are gone can still be removed. **Delete sprint** removes the selected sprint and every ticket/task inside it after the exact sprint name is typed. **Delete project** removes the entire project folder after the exact project name is typed and is available even when only one project exists. Project and sprint removals are backed up outside the vault before deletion; an active or paused Pull for a deleted project is cancelled rather than left orphaned.

The toolbar keeps **Complete sprint**, **Pull sprint**, and **Delete sprint** visible at all times. Complete and Pull stay disabled with a "Select a sprint first." hint until an open sprint is chosen in the Sprint dropdown; a completed or archived sprint shows "This sprint is already closed." Delete is enabled once any sprint is selected. The Sprint dropdown shows task progress (`5/5 tasks`) matching the completion guard.

**Show completed sprints** governs the ticket list, not just the Sprint dropdown: while it is unchecked, tickets in completed or archived sprints are hidden from the list and the status pill counts, and a muted notice reports how many tickets are hidden. Checking it lists those sprints and their tickets again.

## Pull behaviour

- One active or paused Pull at a time. Tickets are processed in board order; blocked tasks wait for unblocked work or for the user to unblock them.
- Each task runs in a fresh DSH session with the chosen workspace/model. The existing orchestrator prompt is preserved.
- The ticket list is frozen when Pull starts. New tasks added to already-in-scope tickets are included; tickets added to the sprint later wait for a future Pull.
- Workspace defaults to the registered workspace matching the project `repo_path`; there is no silent fallback to the first workspace if no match exists. Model defaults to the Host default when omitted.
- Closing a task advances to the next fresh session — unless the ticket carries `Verify` steps, in which case the verifier station runs first. Human/Obsidian completions need no handoff delta and are logged with actor `human`; agent tool completions require the four-line delta.
- Verifier station: when a worker closes a task with a saved handoff delta on a ticket whose `verify` field is non-empty, the Pull opens a fresh verifier session titled `Verify <ref>` (for example `Verify TICKETBO-5.T3`) between that close and the next task, using the same workspace/model and per-task retry budget. The verifier never edits code: it runs the ticket's `Verify` commands against the commit SHA cited in the delta's `Verified` line and records the verdict itself via `vibeboard_verify`.
- The verdict is recorded only by `vibeboard_verify` from that fresh verifier session — never by the worker; the board rejects self-sign-off because the verifier's `actor` must differ from the ticket claimant. A `pass` verdict leaves the task closed and advances the Pull exactly as before (next unblocked task, completion, or wait-for-blockers). A `fail` verdict reopens the task through vault-store with actor `verifier` and the evidence appended as a comment (the stale verdict fields are cleared so the redo is verified in a fresh round), resets that task's retry budget, and pauses the Pull with `PULL_VERIFY_FAILED` for a human; Resume then opens a fresh worker session for the reopened task.
- Verifier session failures reuse the existing Pull failure paths: repeated opens pause via `PULL_RETRY_CAP` (a human resume grants one more attempt), and a dead or missing verifier session surfaces through `PULL_SESSION_MISSING` — during the run, from the watchdog, or at restart recovery — instead of looping or auto-opening a replacement. Tickets without a `verify` field keep the exact pre-station flow.
- Cancel stops scheduling new sessions only; the current DSH session keeps running. **Stop session** asks DSH to cancel the current session and pauses the Pull.
- Opening the next session or sending its prompt can fail: the run pauses with the error and Retry/Cancel rather than retrying in a loop.
- On reload/restart, an active Pull reattaches only if its current task is still open and its recorded session is still live. Otherwise it pauses with PULL_SESSION_MISSING; Resume creates one fresh session for that same open task. A Pull owning a verifier session recovers symmetrically: a live verifier is re-attached as-is without a duplicate session, and a dead one pauses with PULL_SESSION_MISSING instead of auto-opening a replacement. A stale `verifyingTaskRef` marker (task reopened, verdict recorded, delta cleared, or task vanished) is dropped so the worker path handles the run.
- `runtime.json` and its archive are DSH-local; they are never written into Obsidian.

## Obsidian edit behaviour

The plugin polls vault structure every 2 seconds. A valid checkbox/status/title/priority edit made in Obsidian updates the sidebar view and can advance an active Pull. A task ticked in Obsidian is logged as `Completed <task> in Obsidian` with actor `human`; if it was the last task, the ticket becomes `done`. Malformed notes, conflict copies, or partial saves cause the active Pull to pause with an error; conflict copies are never modified.

## Verification

`npm test` runs the original shared and vault-store suites plus the new plugin tests:

- `engine.test.mjs` — import/spec/claims/context/blocker gate/DoR gate/delta gate/task numbering/factory metrics fixtures/verifier verdicts/external Obsidian edit/auto-done/sprint guards/project creation.
- `migration.test.mjs` — counts, backup, legacy logs, Pull archive, non-empty vault refusal, idempotence.
- `host.test.mjs` — ten tools, HTTP routes, workspace preselection, fresh sessions, frozen scope, late tasks, whole-sprint pulls, failure pause/retry, verifier station between tasks, restart recovery/replacement, Cancel semantics, Stop session, external Obsidian edit advancing a Pull, and project/sprint deletion.
- `client.test.mjs` — pure panel helpers: sprint action availability, completed-sprint ticket filtering, and hidden-ticket counts.
