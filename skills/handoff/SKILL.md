---
name: handoff
description: Split the current session into right-sized, token-lean sprint tickets sized to a fixed context budget, and write them to the local Obsidian-backed Ticket board when its tools are available. Use when the user asks for a handoff, a ticket split, or a sprint plan, and when finished work needs to be written back.
---

# Handoff & Token-Lean Sprint Splitter

Convert the current session's decisions and scope into tickets a fresh, context-limited session can finish, and write them where the next session will find them.

## Context Budget (apply to every ticket)

**Ceiling: 150k tokens of estimated peak context per ticket. Target 110–140k.** One ticket is one fresh session, so its budget is the whole session: fixed overhead + every file it reads + every tool result + its own output.

Why 150k: DSH fires context-handoff rollover and compaction as a session approaches the model's context window, at model-dependent thresholds. **150k is the practical ceiling** — a ticket at or under it finishes without either firing mid-work on any typical model and preset: 25k fixed + 85k files + 10k verify + 30k headroom. Compacted sessions lose the file list and the invariants mid-work, which is the failure this budget exists to prevent.

Estimate it; do not guess:

1. **Fixed overhead — 25k.** Persona, tool catalog, skills catalog, time context. Measure it once per preset: start a fresh session and read the first turn's input token count (the turn-eta readout shows it).
2. **Read set — sum the real paths in `Files:`.** Strip `(Symbol)` and `:start-end`, then total the bytes and divide by 3.5 for source code (~3.5 bytes/token; prose is nearer 4). Sum sizes with a shell-native tool (`wc -c` on POSIX shells, or the equivalent on Windows).
3. **Ranged reads are the budget lever.** A whole-file read of 100 KB costs ~29k tokens; the same file read as the 80 lines under the anchor costs ~1k. Add 2k per anchored range, 2k per extra file you must open to follow a symbol.
4. **Tool output — 10k.** One narrow `Verify:` command plus its failure output. A full suite, a build log, or an unfiltered tree listing adds 5–20k on its own.
5. **Headroom — 30k.** The model's own reasoning and diffs, plus one retry.

That leaves roughly **85k of file reading** inside a 150k ticket. If the estimate exceeds 150k, split by file until every ticket fits; never raise the ceiling and hope.

The `Tasks:` list is the execution seam: each task should be finishable in a handful of turns on its own, because a fresh session can be started from one task's spec instead of the whole ticket when the ticket runs large.

Two extra rules for keeping tickets inside budget:

- **Anchor every file over ~140 KB.** `Files: src/big.ts:120-260 (Symbol)` is a budget instruction, not decoration. A ticket that says "read the file" where the file alone costs 40k is already over budget.
- **Put cross-ticket knowledge in `Contracts:`, not in prose.** The next session starts from its spec only. Anything it must know from this conversation belongs in the sprint goal, the ticket's `Contracts:`, or an upstream handoff delta — otherwise it re-reads the same files and pays twice.

## Splitting Rules (Shared Read-Set & Context Budget)

Evaluate shape before splitting — never over-split tightly coupled edits into tiny chats (each fresh session pays the 25k fixed overhead again):
- **Group by shared read set:** edits that inspect the same 2–4 files stay in one ticket.
- **Split when** a ticket crosses into a disjoint file set or layer, needs a heavy build/test loop, exceeds the 150k estimate, or would run past ~10 turns. Every extra ticket costs ~25k of fixed overhead, so two 75k tickets beat three 50k ones.
- **Sizing guide:** `1 ticket` (1–4 coupled files, one layer, ≤140k) | `2 tickets` (2 distinct surfaces or impl + verify) | `3–4+ tickets` (multi-layer: schema, worker/API, UI, deploy). State `N tickets` + 1-line rationale + the largest estimate.

## Output Mode

Pick the first mode whose tool is available.

- **Board Mode (`vibeboard_import` is available — the usual case):** Build both parts below, then call `vibeboard_import` once with the raw ticket Markdown (no code fence) and an explicit `sprintName`, plus `sprintGoal` carrying the Invariant Header. Reply in chat with only the compact summary table (`Key | Title | Blocked by | Files`) that the tool returns — never echo the full ticket bodies.
- **Markdown Fallback Mode (no board tool):** Output Part 1 followed by Part 2 in a single fenced Markdown code block. Never append a workflow tutorial or continuity footer unless asked.

## Part 1: Sprint Overview & Invariant Header

Store once at the sprint/parent level — never duplicate inside tickets:
- **Split Rationale:** `N tickets` — 1-line justification from shared read sets, layer boundaries, and the largest per-ticket estimate. Chat only; the board does not store it.
- **Invariant Header (3–6 lines max):**
  - **Project & Stack:** Repo/app, platforms, packages/runtime.
  - **Constraints:** Non-negotiable guardrails (secrets, scratch isolation, compatibility).
  - **Locked Decisions:** Settled cross-ticket architecture only.

In Board Mode the board keeps only the sprint `name` and `goal` at parent level. Pass the Invariant Header as `sprintGoal` (if omitted, the first `#` H1 in the Markdown becomes the goal); every task spec then renders it as `Sprint Invariants: <sprintName> — <sprintGoal>`. Anything that must cross tickets beyond that belongs in those tickets' `Contracts:` / `Precheck:` — not only in chat.

## Part 2: Lean Ticket Template (`Ticket 1` .. `Ticket N`)

Use the exact field labels below. In Markdown Fallback Mode, output all tickets in one fenced `markdown` block; in Board Mode, pass the same ticket Markdown to `vibeboard_import` without the fence. The parser reads these labels literally, so do not rename them, reorder past `Tasks:`, or wrap a value onto an unindented new line.

```markdown
Ticket [X]: [Action Title]
Type: [Feature | Bug | Chore | Spike | Refactor | Docs]
Priority: [Critical | High | Medium | Low]
Blocked By: [None | Ticket Y | KEY-ID]
Files: [path/file.ts:start-end (Symbol), path/file2.ts (Symbol)]
Context: [~Nk = 25k fixed + Nk files + Nk verify; ceiling 150k]
Precheck: [path#Symbol exists on disk; else stop and report]
Contracts: [Optional; 1–3 lines of cross-ticket signatures/payloads; omit if None]
Tasks:
- [ ] [Concrete implementation unit 1]
  Verify: [<narrow task-scoped test/typecheck cmd>]
- [ ] [Concrete implementation unit 2]
  Verify: [<narrow task-scoped test/typecheck cmd>]
- [ ] [Edge case / state sync unit]
  Verify: [<narrow task-scoped test/typecheck cmd>]
Verify: [<final integrated ticket check; run only after the last task>]
Guard: [1-line regression invariant]
```

### Strict Formatting Rules
1. **Exact labels:** `Ticket X:`, `Type:`, `Priority:`, `Blocked By:`, `Files:`, `Context:`, `Precheck:`, `Contracts:` (optional), `Tasks:`, the indented task-level `Verify:` lines, the top-level `Verify:`, `Guard:`.
2. **Vocabularies:** `Type` accepts only `Feature`, `Bug`, `Chore`, `Spike`, `Refactor`, `Docs` (case-insensitive); anything else (e.g. `UI/UX`, `Ops`) silently becomes `Feature`. `Priority` is `Critical`, `High`, `Medium`, `Low` (`P0`–`P3` aliases parse; unknown becomes `Medium`).
3. **`Context:` carries the estimate and its parts** (example: `Context: ~78k = 25k fixed + 46k files + 7k verify`). It travels into the hydrated spec, so the executing session sees its own budget. A ticket without it is incomplete.
4. **Blocked By vocabulary:** `None`, `Ticket 2` (another ticket in this same handoff), or a literal key such as `VB-7` for a ticket already on the board. The board converts same-handoff `Ticket N` refs into the keys it assigns, so one sprint can depend on itself without naming keys you cannot know yet. Refs that match no board ticket are kept in `externalBlockers` and do not gate work. Separate multiple refs with commas. Task-level deps go inline at the end of a task line — `- [ ] Title (blocked by: VB-1.T1)` — using a literal full task key already on the board (`Ticket N` is not resolved there); this form also makes the upstream task's saved delta appear in the task spec.
5. **Symbol/line anchors:** annotate `Files:` with line ranges (`file.ts:40-95`) or symbol names (`file.ts (Class.method)`), especially for files over ~140 KB — a fresh session jumps straight to a ranged read on turn 1.
6. **Scoped `Tasks:` & `Verify:`:** 2–5 actionable `- [ ]` items per ticket. Put each task's narrow command on an indented `Verify:` line immediately after its task; do not bury commands in the task title. Every task in a multi-task Pull ticket must have its own task-level `Verify:` (single-task tickets may rely on the top-level gate). The top-level `Verify:` is the final integrated gate; it is checked only after the last task and may require the full suite or build. An intermediate task without its own Verify advances without an independent verifier, so do not leave it out.
7. **No boilerplate or code dumps:** never paste code blocks or repeat per-ticket stop-boundary prose; a code block in the handoff is context spent twice.

## Writing to the Board

**Backend:** this build is the Obsidian edition. Board state is a dedicated local Obsidian vault (config `vaultPath`, resolved from plugin settings, then the `VIBEBOARD_VAULT_PATH` environment variable, then `<home>/Vibeboard-DSH`); active Pull/runtime state is `<DSH home>/vibeboard-obsidian/runtime.json` (Windows: `%DSH_HOME%\vibeboard-obsidian\runtime.json`; `<DSH home>` is `<home>/.dsh` when `DSH_HOME` is unset). `<DSH home>/vibeboard/board.json` (Windows: `%DSH_HOME%\vibeboard\board.json`) is only a legacy migration source. Write through the `vibeboard_*` tools, not by hand-editing vault notes. Valid Obsidian edits (checkbox, status, title, priority) are picked up by a ~2 s watcher; a task ticked in Obsidian is logged as a human completion and needs no handoff delta.

`vibeboard_import` takes `markdown` (required) plus optional `project`, `projectName`, `repoPath`, `sprintName`, `sprintGoal`, and `targetStatus` (`backlog | ready | in_progress`; default `ready`).

- **Project:** with exactly one project on the board, `project` may be omitted; with several it is required (`project is required when the vault has more than one project`). An unknown `project` / `projectName` creates a new project; its key prefix is derived from that name (max 8 characters). When the project repository is known, pass `repoPath` so a newly created project gets a default Pull workspace and VibeBoard enforces commit-SHA citations on handoff deltas. Existing projects must already carry their `repo_path`; re-import does not backfill it.
- **Sprint:** pass `sprintName` explicitly on every import. An existing sprint with that name (case-insensitive) is reused; otherwise a new sprint is created under that name. If `sprintName` is omitted, the board reuses the active literal `SPRINT 1` or allocates `SPRINT <n>`; while that `SPRINT 1` is active, importing with a new explicit name renames it instead of creating a second sprint. `sprintGoal` is what every task spec shows; if omitted, the first `#` H1 heading of the Markdown is used.
- **Upsert:** tickets are matched by title within the target sprint (case-insensitive) and updated in place, so re-importing the same titles corrects those tickets instead of duplicating them. A re-import rewrites the ticket fields and matched tasks' titles, blockers, and task-level `Verify` lines from the Markdown and applies `targetStatus` (default `ready`) to existing tickets too — it can reset an in-progress or done ticket to `ready`. Done flags and saved handoff deltas on matched tasks are preserved. Prefer importing once before work starts; if you re-import mid-sprint, pass the intended `targetStatus` and expect field/status rewrites.
- **Return:** `{ projectId, projectKey, sprintId, sprintName, count, tickets: [{ action, ticketKey, title, taskCount, blockedBy }], table }`. `table` is the ready-to-show Markdown table (`| Key | Title | Blocked by | Files |`). Reply with only that table and report the `ticketKey` values — every later session uses them.
- Import once, with every ticket, in a single call, so same-handoff `Ticket N` refs resolve against the whole set and you get one keys table.
- If import fails with `EMPTY_HANDOFF` (blank Markdown) or `VALIDATION_ERROR` (bad/missing ticket heading or title), fix the `Ticket N:` headings/titles and re-import; do not silently fall back to Markdown.

## Board Pull (fresh-session orchestration)

The board can run the one-task-per-session loop itself through `vibeboard_pull`:

- `action: "options"` (optional `project`) returns the registered `workspaces`, `models`, `defaultModel`, the project's `defaultWorkspaceId` (matched from `repoPath`), and `projectKey`.
- `action: "start"` requires exactly one of `ticketKey` or `sprint`, plus optional `workspace` (id, title, or path), `provider`, `model`, `reasoningEffort`. It opens the first unblocked open task in a fresh DSH session and sends that session the Pull prompt (claim → `vibeboard_spec` → work → close with delta). Closing the task advances to the next unblocked task in another fresh session. A whole-ticket pull covers that ticket's tasks; a whole-sprint pull freezes the ticket list at start (new tasks added later to in-scope tickets are included; tickets added to the sprint later wait for a future pull).
- **Workspace:** an explicit `workspace` wins; otherwise the registered workspace matching the project's `repoPath` is used; there is no silent fallback to another workspace. **Model:** explicit provider/model (checked against the catalog), else the Host default.
- **Verification scope:** after a task closes, the Pull runs that task's indented `Verify:` through a fresh verifier; the top-level `Verify:` runs only after the ticket's final task. Do not ask a worker to satisfy the final integrated gate at an intermediate task.
- One Pull may be active or paused at a time (`PULL_ACTIVE`). `cancel` stops scheduling future sessions only — the current session keeps running. `stop-session` asks DSH to cancel the current session and pauses the Pull. `resume` / `retry` continues a paused Pull; if the recorded session is gone, a fresh session is opened for the same open task. A failure opening or sending the next session pauses the Pull with the error instead of retrying in a loop.

## Execution & Handoff Delta Protocol

- **1 task = 1 fresh session.** A ticket is a container; the session runs one task. Pull the spec with the task key (`vibeboard_spec` with `ticketKey` + `taskKey`, or the per-task Copy button on the board) so the prompt carries one task, not the whole ticket. Stop once the task's `Task Verify` passes; the ticket-level `Verify` is the final integrated gate and is not expected to pass before the last task. Never carry this conversation into the next session. `vibeboard_pull` automates this loop for Pulled work.
- **Start from the board, not from chat history:** call `vibeboard_spec` with the ticket key (add `taskKey` for one task) before editing code. Its text carries `Sprint Invariants:` (sprint name + goal), the ticket/task lines, a task's `Task Verify` when present, `Parent Invariants:` (`Files`, `Context`, `Precheck`, `Contracts`, the final gate `Ticket Verify` on task specs, `Guard`), and `Resolved Blockers:`. In this build `Upstream Handoff Deltas:` is rendered only when the task is blocked by a literal upstream task key (rule 4); a ticket-level `Blocked By: VB-1` gates the work but does not pull VB-1's task deltas into the prompt, and whole-ticket specs include no upstream deltas. Anything the next session must know across tickets belongs in that ticket's `Contracts:` or the sprint goal.
- **Stay inside the budget:** read the anchored ranges first; open a whole file only when the anchor is missing or wrong. If the spec's `Context:` estimate turns out to be too low, say so in the delta instead of silently reading 40k more.
- **Respect the blocker line:** when the spec contains `WARNING: BLOCKED BY ...`, stop and report it. Do not claim or close blocked work — the board refuses it with `UPSTREAM_BLOCKED`. `forceOverride: true` is only for an explicit user-approved override.
- **Claim before working:** `vibeboard_update` with `{ ticketKey, claim: true }` — this records `claimedBy` (default `agent`; pass `claimedBy: "DSH"` to match the Pull prompt) and moves `backlog` / `ready` tickets to `in_progress`.
- **Close each task with its 4-line delta:** `vibeboard_update` with `{ ticketKey, taskKey, isDone: true, handoffDelta }`, where `handoffDelta` has these four labels, each with a non-empty value:
  ```text
  Changed: <comma-separated file paths>
  Contracts: <new/changed symbols or payloads | None>
  Verified: <cmd> PASS (commit <7-40 char sha>)
  Next/Caveats: <follow-ups, deviations, or budget caveats | None>
  ```
  Commit before closing, and include the commit SHA in `Verified` whenever the project is git-backed. The canonical labels are `Changed / Contracts / Verified / Next/Caveats`; the legacy `Deviations:` label is accepted in place of `Next/Caveats:`. The check is case-insensitive and requires all four labels with non-empty values on their own lines (extra lines are ignored).
- **Closing the ticket:** the board marks the ticket `done` automatically when its last task closes, so no `status: "done"` is needed. `status: "done"` is rejected (`VALIDATION_ERROR`) while any task is still open; only pass it once every task is complete. Update results return `unblockedTickets`, `unblockedTasks`, `reblockedTickets`, and `reblockedTasks` (full keys such as `VB-1` / `VB-1.T1`) — report those cascades to the user.
- **Reopening a task:** pass `isDone: false` together with `handoffDelta`; the current build rejects `isDone: false` alone with `VALIDATION_ERROR: nothing to change on the task`. Expect `reblockedTickets` / `reblockedTasks` cascades when it was unblocking downstream work.
- **Human edits count too:** a task ticked in Obsidian is logged as `Completed <task> in Obsidian` (actor `human`), needs no delta, and marks the ticket `done` if it was the last task; the vault watcher can advance an active Pull.
- **Next-session pull:** load only the target ticket's spec (plus any `Upstream Handoff Deltas:` it already injects) — never unrelated tickets or full comment histories. Because ticket-level blockers do not auto-inject deltas in this build, put required cross-ticket facts in `Contracts:` or the sprint goal.
- **No board tool available?** Emit the 4-line delta as the closing summary instead, and say the tickets were not written to a board.

## Safety
- Redact secrets, API keys, tokens, and private URLs before output.
- Never include filler prose or open-ended "improve the rest of the codebase" instructions.
- Board tickets are local to this machine; do not paste them into a public issue without checking the user.
