# Pull and Verification

This document describes the work loop the board drives: the gates a ticket must pass before work starts, how Pull runs one task per fresh DeepSeek Harness (DSH) session, the independent verifier station that runs task-scoped checks between tasks and the ticket final gate after the last task, and the four-line handoff delta that closes agent work. For the component layout and data flow see [architecture.md](architecture.md); for settings see [configuration.md](configuration.md); the canonical overview is the [root README](../README.md).

## Gates before work

### Blocker gates

Blockers model "this waits for that". `vibeboard_blocker` links or unlinks a dependency between two tickets, and every link is checked against two guards:

- **Cycle guard:** linking ticket A as blocked by B is refused with `CYCLE_DETECTED` when B already waits (directly or transitively) on A, or when A would block itself.
- **Cross-project guard:** a blocker must live in the same project as the waiting ticket; a cross-project link is refused with `CROSS_PROJECT_DEPENDENCY`.

Unresolved upstream blockers gate work, not just the UI: moving a blocked ticket into `in_progress`, `in_review`, or `done` is refused with `UPSTREAM_BLOCKED` until its upstream blockers complete. An explicit user-approved override (`forceOverride` with a `forceOverrideReason` of at least 20 characters naming who approved and why) bypasses the gate and is logged. Blocker metadata (`blocks`, `isBlocker`, `isBlocked`) is derived by the store on every change, and deleting a ticket or task cleans dead blocker references from downstream tickets and logs the cascade.

Pull honors blockers: blocked tasks are skipped in board order. If every open task in scope is blocked, an active Pull waits for blockers (and starting such a Pull fails with `PULL_BLOCKED`, listing the blockers).

### Definition-of-ready (DoR) gate

A ticket is ready-eligible when its `Verify` field is non-empty **and** it carries at least one non-empty contract; `spike` and `docs` tickets are exempt. The gate is enforced only on transitions into `ready`, never on other status moves:

- `vibeboard_update` with `status: "ready"` on a non-eligible ticket throws `VALIDATION_ERROR` naming the missing fields (`verify`, `contracts`) before any write; the rejected transition changes nothing.
- `vibeboard_import` with `targetStatus: "ready"` (the default when omitted) never fails on the gate: a non-eligible ticket is demoted to `backlog` instead, and a `DoR gate: missing <fields>` system log naming the same fields is appended to the ticket. Imports targeting `backlog` are not gated.
- A ticket that is already `ready` is never re-checked or demoted; moving out of `ready` is never gated.

The missing-field logic is shared between the plugin engine and vault-store, so both name the same fields. The gate keeps only ready-eligible tickets in `ready`, which is what makes the Pull loop and the verifier station trustworthy: anything Pull can start already has Verify steps to check it against.

## Pull: one task per fresh session

### Starting a Pull

`vibeboard_pull` with `action: "start"` takes exactly one of `ticketKey` or `sprint`. Only one Pull can be active or paused at a time; a second start fails with `PULL_ACTIVE`. Before the first session opens:

- If every open task in scope is blocked, the start fails with `PULL_BLOCKED`.
- If the scope has no open tasks, the start fails with `PULL_EMPTY`.

Scope is frozen at start: the run records the scoped ticket keys in board order. New tasks added to already-in-scope tickets are included; tickets added to the sprint later wait for a future Pull.

### Workspace and model selection

- **Workspace:** pass a workspace id, title, or directory path, or omit it and the registered workspace matching the project's `repoPath` is used. There is no silent fallback: if no registered workspace matches, the start fails with `PULL_WORKSPACE` and asks you to choose.
- **Model:** pass a provider/model (optionally a reasoning effort) or omit it for the Host default model. An unavailable or unusable model fails with `PULL_MODEL`.
- `vibeboard_pull` with `action: "options"` lists the available workspaces, models, the project repo match, and the default model for the current host.

### The fresh-session loop

Each task runs in a brand-new DSH session titled `Pull <TICKET.TASK> — <title>`, created with the run's workspace and model. The session prompt (rendered by the plugin) instructs the session to:

1. work on exactly this one task and no other;
2. claim the ticket first (`vibeboard_update` with `claim: true` and status `in_progress`);
3. read the hydrated spec (`vibeboard_spec`) before editing code;
4. act as the orchestrator: delegate implementation and its Verify step to a subagent, then review the reported result;
5. close the task with the four-line handoff delta (`vibeboard_update` with `isDone: true` and `handoffDelta`);
6. stop after the one task — the board opens the next session automatically.

When a task closes, the run advances: on a ticket with `Verify` steps the verify gate runs first (next section), then the next unblocked task in board order opens in another fresh session. When every task in scope is done, the run completes; when the remaining work is blocked, the run waits for blockers.

### Pause, resume, cancel, retry

A run pauses with a typed error code instead of looping or guessing:

| Code | Cause |
| --- | --- |
| `PULL_FAILED` | opening the next session or sending its prompt failed |
| `VAULT_INVALID` | the vault could not be read (malformed notes, conflict copies, partial saves) |
| `PULL_SESSION_MISSING` | the recorded session is gone — during the run, from the watchdog, or at restart recovery |
| `PULL_STALLED` | the session is alive but the board has seen no progress for over 2 hours |
| `PULL_BUDGET_EXCEEDED` | the run has been going for over 12 hours |
| `PULL_RETRY_CAP` | a task (or its verifier) has already been opened 3 times in this Pull |
| `PULL_VERIFY_FAILED` | the verifier failed the task; the task is reopened for rework |
| `PULL_SESSION_STOPPED` | Stop session ended the current session |

- **Resume** (or **retry**, which takes the same path) continues a paused run: it re-attaches to a live session when one exists, and otherwise opens one fresh session for the same open task. A resume from `PULL_RETRY_CAP` clears that task's attempt counter, granting exactly one more attempt. A resume of a pause that a verifier session owned re-opens the verifier — or the worker, when a `fail` verdict already reopened the task.
- **Cancel** stops scheduling new sessions only; the current DSH session keeps running.
- **Stop session** asks DSH to cancel the current session and pauses the Pull; Resume then opens a fresh session for the open task, or Cancel ends the Pull.

### Recovery after restart

On reload or restart, an active Pull re-attaches only if its current task is still open and its recorded session is still live. Otherwise it pauses with `PULL_SESSION_MISSING`; Resume creates one fresh session for that same open task. A Pull owning a verifier session recovers symmetrically: a live verifier is re-attached as-is without a duplicate session, and a dead one pauses with `PULL_SESSION_MISSING` instead of auto-opening a replacement. A stale `verifyingTaskRef` marker (task reopened, verdict recorded, delta cleared, or task vanished while the host was down) is dropped, so the worker path handles the run and a later task close is never misread as a live verifier session.

## The verifier station

Every task can carry its own `Verify:` line in the ticket Markdown (rendered as an indented `Verify:` under the task). That is the task-scoped check. The ticket's top-level `Verify` is the final integrated gate and runs only after the ticket's last unfinished task closes; it is never required to pass at an intermediate task.

When a task closes, the verifier gets:

- the task's own `Verify`, whenever present;
- the ticket's final `Verify` only when every other task on that ticket is already done.

If both exist on the final task, both are checked. A non-final task with no task-level `Verify` owes no verifier and the Pull advances normally. Tickets with no applicable checks keep the pre-station behavior.

### What runs

When a worker closes a task with a saved handoff delta and an applicable task or final-gate `Verify`, the Pull opens a fresh verifier session titled `Verify <TICKET.TASK>` (for example `Verify VB-3.T2`), using the same workspace and model and consuming the same per-task retry budget as worker sessions. The verifier never edits code and never changes the board beyond the single verdict call. Its prompt shows the task-scoped commands and, on the final task only, the ticket-level commands (intermediate prompts explicitly defer the final gate). It directs the verifier to, in order:

1. find the delta's commit SHA in the `Verified` line and confirm the commit exists in the repository (for example `git show --stat <sha>`);
2. run every command listed for this task against that commit's state — for example in a temporary git worktree checked out at that SHA (removed afterwards), or directly if the current checkout already is that commit — without disturbing the main working tree, committing, or changing code to make the commands pass;
3. record the verdict itself via `vibeboard_verify`, with the exact commands run and their results as `evidence`.

### Independence rules

- The verdict is recorded **only** by `vibeboard_verify` from that fresh verifier session — never by the worker.
- The verifier's `actor` must differ from the ticket claimant; the board rejects self-sign-off.
- A verdict may only be recorded on a task that is closed and already carries a saved handoff delta.
- The verdict persists on the task (`verifiedBy`, `verifyVerdict`, `verifyEvidence`) and writes a `Verify:` system log on the ticket.

### Verdict routing

- **`pass`:** the task stays closed and the Pull advances exactly as before — next unblocked task, completion, or wait-for-blockers.
- **`fail`:** the task is reopened through vault-store with actor `verifier`, the evidence is appended as a comment, the stale verdict fields are cleared so the redo is verified in a fresh round, and that task's retry budget is reset. The Pull pauses with `PULL_VERIFY_FAILED` for a human; Resume then opens a fresh worker session for the reopened task.

Verifier session failures reuse the existing Pull failure paths: repeated opens pause via `PULL_RETRY_CAP` (a human resume grants one more attempt), and a dead or missing verifier session surfaces through `PULL_SESSION_MISSING` — during the run, from the watchdog, or at restart recovery — instead of looping or auto-opening a replacement.

## The four-line handoff delta

Agent-driven task completion requires a four-line delta:

```text
Changed: what changed, in which files and behaviour
Contracts: which contracts or interfaces it touched (or an explicit empty answer such as "no contract changes")
Verified: how it was verified — the command and its result; cite the commit SHA when the project repoPath is a git repository
Next/Caveats: what comes next, risks, or known gaps (the legacy "Deviations" label is also accepted)
```

### Validation rules

`vibeboard_update` validates the delta before any write when an agent closes a task:

- **Shape:** at least four labeled lines; the labels `Changed`, `Contracts`, `Verified`, and `Next/Caveats` (or `Deviations`) must all be present, or the close is rejected with `VALIDATION_ERROR`.
- **Substance:** placeholder answers are rejected — "looks good", "done", "tbd", "pass", "no verification", and similar filler fail with the reason; the `Verified` line must state how the work was verified, while `Changed` and `Contracts` may carry an explicit empty answer such as "no changes" or "no contract changes".
- **Commit citation:** when the project's `repoPath` is a git repository, the `Verified` line must cite the commit SHA (7–40 hex characters) of the committed work, e.g. `Verified: npm test PASS (commit 1a2b3c4)`.

### Who needs one

- **Agent completions** (`vibeboard_update` with `isDone: true` from a session) must supply the delta; the close is rejected without it.
- **Human completions need no delta:** a task ticked in Obsidian is recorded with actor `human` (`Completed <task> in Obsidian`), and closing or reopening tasks through the sidebar follows the same human path. Only agent tool completions are delta-gated.

### Where it goes

The delta is saved on the task, rendered as a blockquote under its task line in the ticket note, and hydrated into downstream task specs as upstream handoff deltas — so a session starting after a blocked ticket unblocks reads exactly what actually changed, not a summary.

## See also

- [architecture.md](architecture.md) - component layout and the sidebar -> plugin -> vault-store -> Obsidian data flow.
- [README.md](../README.md) - overview, the ten-tool table, and limitations.
- [installation.md](installation.md) - install, configure, and verify steps.
- [configuration.md](configuration.md) - every setting, environment variable, and default.
- [skills.md](skills.md) - how `grill-me` and `handoff` feed tickets into the board.
