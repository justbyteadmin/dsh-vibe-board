# Workflow Skills

This repository bundles two DSH workflow skills that drive the planning workflow around the Ticketboard plugin:

- **`grill-me`** ([`skills/grill-me/SKILL.md`](../skills/grill-me/SKILL.md)) — interviews you in focused rounds until every design, UX, auth, and edge-case decision is locked, then closes with a compact Decision Summary.
- **`handoff`** ([`skills/handoff/SKILL.md`](../skills/handoff/SKILL.md)) — turns the settled decisions into right-sized, token-budgeted sprint tickets and writes them to the board, or to Markdown when no board tool is present.

Install steps — running `npm run install:skills` from the clone root, which copies `skills/grill-me` and `skills/handoff` into `<DSH home>/skills` (or `<home>/.dsh/skills` when `DSH_HOME` is unset) — and the post-install new-session check are described in [skills/README.md](../skills/README.md) and summarized below. This page explains when to use each skill and how handoff delivers its tickets.

## When to install each skill

### grill-me: before coding, while decisions are still open

Install and run `/grill-me` when design, UX, auth, or edge-case branches are still undecided and you want them resolved before any code is written. The skill asks 3–5 high-leverage questions per round, always offering a bold recommended default, and walks down the design tree until no ambiguous branch remains. It stays read-only until you explicitly say to stop grilling and build, then closes with a **Decision Summary** (`Locked Decisions`, `Edge Cases`, `Open Risks`) that is ready to feed `/handoff`.

### handoff: after decisions are settled

Install and run `/handoff` once the decisions are locked and you want the work split into right-sized, token-budgeted sprint tickets (150k-token ceiling per ticket). Feed it the grill-me Decision Summary, or any settled scope: it produces a sprint overview with an invariant header and lean tickets in the board-compatible format, each sized so a fresh, context-limited session can finish it.

### Installing both skills

Both skills install with one command from the clone root:

```bash
npm run install:skills
```

The installer (`scripts/install-skills.mjs`) copies `skills/grill-me` and `skills/handoff` into the DSH skills directory: `<DSH home>/skills` when the `DSH_HOME` environment variable is set to a non-empty value, otherwise `<home>/.dsh/skills`. It is Node-only (no shell required) and idempotent — re-running overwrites the previous copies.

> **Note:** DSH loads skills at session start, so a skill installed mid-session stays invisible until you start a **new** DSH session. After installing, start a fresh session and confirm `/grill-me` and `/handoff` appear — the check is in [skills/README.md](../skills/README.md).

## Workflow dependencies, not plugin-load requirements

The skills are optional workflow dependencies of the planning workflow. Neither is required for the plugin to load or run:

- The plugin (`@local/dsh-vibeboard-obsidian`) loads, the Ticketboard sidebar works, and the `vibeboard_*` tools work without the skills installed.
- The skills work without the plugin: `/handoff` degrades gracefully to Markdown Fallback Mode when no board tool is available (see below).
- Nothing in the plugin config references the skills. [`cordis.patch.yml`](../packages/dsh-plugin/cordis.patch.yml) only registers the bundle, and [`package.json`](../packages/dsh-plugin/package.json) depends only on the `@vibeboard/shared` and `@vibeboard/vault-store` workspace packages. There is no skill setting to enable in the plugin.

The division of labor: the skills drive the planning workflow (decisions in, tickets out); the plugin provides the board (tickets in, sessions out).

## Board Mode: handoff with the plugin loaded

Board Mode is selected automatically by tool availability, not by a setting. When the plugin is loaded and a vault is configured, `vibeboard_import` is available and `/handoff` uses it:

1. The skill builds both parts: Part 1 (Sprint Overview & Invariant Header) and Part 2 (the lean tickets, `Ticket 1` … `Ticket N`).
2. It calls `vibeboard_import` **once**, with the raw ticket Markdown (no code fence), an explicit `sprintName`, and `sprintGoal` carrying the Invariant Header.
3. The tickets are written into the configured vault (resolution order below), and the board assigns ticket keys; same-handoff `Ticket N` references resolve against the whole imported set.
4. The tool returns a compact summary table (`Key | Title | Blocked by | Files`), and the skill replies in chat with only that table and the ticket keys — never the full ticket bodies.
5. Those keys are what later Pull sessions use: `vibeboard_spec` hydrates a task spec, `vibeboard_update` claims and closes tasks, and `vibeboard_pull` runs the one-task-per-session loop.

The ticket Markdown uses the literal labels (`Ticket X:`, `Type:`, `Tasks:`, the indented task-level `Verify:` lines, the top-level final `Verify:`, …) parsed by [`packages/shared/src/handoff_parser.ts`](../packages/shared/src/handoff_parser.ts), so handoff output stays compatible with the board. Each task's indented `Verify` is checked when that task closes; the top-level `Verify` is the final integrated gate checked only after the last task. The full import and Pull protocol is documented in [skills/handoff/SKILL.md](../skills/handoff/SKILL.md) and [packages/dsh-plugin/README.md](../packages/dsh-plugin/README.md).

## Markdown Fallback Mode: handoff without a board tool

When `vibeboard_import` is not available — the plugin is not loaded, or no vault is configured — `/handoff` emits the same content as plain Markdown instead:

- **Part 1 — Sprint Overview & Invariant Header:** split rationale, project & stack, constraints, and locked decisions, stored once at sprint level.
- **Part 2 — the tickets:** all tickets (`Ticket 1` … `Ticket N`) in a single fenced `markdown` code block, using the same lean ticket template and labels as Board Mode.
- Nothing else is appended: no workflow tutorial and no continuity footer unless you ask for one.
- Nothing is written to the board or the vault, and no ticket keys are assigned.

The output is still board-compatible: once a board is available (for example, after enabling the plugin), the fenced Markdown can be pasted into `vibeboard_import` — the parser reads the same labels — and the board assigns the keys.

## Configurable vault and Pull orchestration

The board vault is configurable, with no hardcoded drive path. The plugin resolves it in this order:

1. `vaultPath` in the plugin row configuration (bundle settings),
2. the `VIBEBOARD_VAULT_PATH` environment variable,
3. `<home>/Vibeboard-DSH`.

Board Mode writes tickets into whichever vault that resolution picks; Markdown Fallback Mode writes nothing anywhere.

Pull orchestration — the one-task-per-fresh-session loop, whole-ticket and whole-sprint pulls, pause/resume/cancel — lives in the plugin (`vibeboard_pull` and its engine), not in the skills. Pull sessions run on a DSH model you choose or the host default, in the registered workspace matching the project; the skills never pin a model or route. The handoff skill ends at delivering tickets and their keys; starting and running Pulls is the plugin's job.

## Related files

- [skills/README.md](../skills/README.md) — install commands, new-session check, and the `/grill-me` → `/handoff` flow.
- [skills/grill-me/SKILL.md](../skills/grill-me/SKILL.md) and [skills/handoff/SKILL.md](../skills/handoff/SKILL.md) — the skills themselves.
- [packages/dsh-plugin/README.md](../packages/dsh-plugin/README.md) — plugin configuration, migration, and Pull semantics.
- [README.md](../README.md) — the canonical repository overview.
