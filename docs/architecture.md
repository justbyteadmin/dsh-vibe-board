# Architecture

This document explains how Vibe Board fits together: how the DSH sidebar drives the board, what each npm workspace owns, how board state lives in the Obsidian vault, where runtime state and locks live, and how the optional legacy migration works. For setup see [installation.md](installation.md); for every setting and default see [configuration.md](configuration.md); for the work loop see [pull-and-verification.md](pull-and-verification.md); the canonical overview is the [root README](../README.md).

## End-to-end data flow

Every board change follows the same path: **sidebar -> plugin -> vault-store -> Obsidian**.

```text
+----------------------------------------------------------------+
| DeepSeek Harness (DSH)                                         |
|   Ticket board sidebar panel (packages/dsh-plugin/client.js)   |
|   reads  GET /vibeboard/api/board|spec|pull-options|migration  |
|   writes POST /vibeboard/api/op                                |
+----------------------------|-----------------------------------+
                             v
+----------------------------------------------------------------+
| Plugin host (packages/dsh-plugin/index.js)                     |
|   ten vibeboard_* tools | Pull orchestrator | vault watcher    |
+----------------------------|-----------------------------------+
                             v
+----------------------------------------------------------------+
| TicketboardEngine (packages/dsh-plugin/engine.js)              |
|   DoR / delta / blocker gates | runtime.json | view shaping    |
+----------------------------|-----------------------------------+
                             v
+----------------------------------------------------------------+
| @vibeboard/vault-store (ObsidianVaultStore)                    |
|   Markdown/YAML serializers | Bases files | fs-safe I/O,       |
|   external lockfiles, backups | @vibeboard/shared schemas      |
+----------------------------|-----------------------------------+
                             v
+----------------------------------------------------------------+
| Dedicated Obsidian vault                                       |
|   _project.md | Sprints/*.md | Tickets/*.md | Attachments/     |
|   Board Overview.base | <project>/Board.base (Bases views)     |
+----------------------------------------------------------------+

Outside the vault: the runtime directory holds runtime.json, locks/,
backups/, and archive/ (see "Runtime state outside the vault").
```

Step by step:

1. **Sidebar -> plugin.** The Ticket board panel (`packages/dsh-plugin/client.js`) renders in the DSH sidebar. It reads the board over the plugin's HTTP routes (`GET /vibeboard/api/board`, `/spec`, `/pull-options`, `/migration`) and sends every operation as `POST /vibeboard/api/op`. It refreshes about every 2 seconds.
2. **Plugin host.** `index.js` registers the ten `vibeboard_*` tools, the HTTP route layer, the Pull orchestrator (with the verifier station), and the vault watcher. Tool calls and sidebar operations go through the host into the engine.
3. **Engine.** `TicketboardEngine` (`engine.js`) is the plugin's board core: it enforces the definition-of-ready, handoff-delta, and blocker-override gates, owns `runtime.json` (the active Pull and its history), and shapes vault snapshots into the views the tools and sidebar read.
4. **vault-store.** `ObsidianVaultStore` (`packages/vault-store/src/store.ts`) is the only component that reads or writes the vault. It serializes and parses the Markdown/YAML notes, generates the Bases (`.base`) files, and performs fs-safe I/O: retrying writes, external lockfiles, backups before overwrites, and conflict-copy protection.
5. **Obsidian.** The vault is a plain Obsidian folder. Open it as a vault in Obsidian and the notes and Bases views render natively; human edits made there are picked up by the plugin's watcher (see below).

The plugin reads and writes the vault only through `@vibeboard/vault-store`; the engine, tools, and sidebar never touch vault files directly.

## Package responsibilities

The repository is an npm workspace with three packages, and the dependency direction is one-way: `dsh-plugin` depends on `vault-store`, which depends on `shared`.

| Workspace | Package | Responsibility |
| --- | --- | --- |
| `packages/shared` | `@vibeboard/shared` | Zod schemas (canonical statuses, tickets, tasks, verifier verdicts), the handoff Markdown parser, the dependency-cycle guard, blocker metadata, and sprint queue helpers. Pure types and functions; no file access. |
| `packages/vault-store` | `@vibeboard/vault-store` | The Obsidian vault engine: YAML frontmatter and Markdown serializers (`yaml.ts`, `markdown.ts`), Bases generators (`bases.ts`), note I/O (`note_io.ts`), fs-safe writes with retries, lockfiles, backups, and conflict-copy handling (`fs_safe.ts`), and the store operations for projects, sprints, tickets, tasks, logs, and handoff imports (`store.ts`). |
| `packages/dsh-plugin` | `@local/dsh-vibeboard-obsidian` | The DSH Host/Client plugin: sidebar panel (`client.js`), host, tools, HTTP routes, Pull orchestrator and verifier station (`index.js`), board core and gates (`engine.js`), pull views and prompts (`views.js`), legacy migration (`migration.js`), and read-only factory metrics (`metrics.js`). |

Module highlights:

- `packages/shared/src/`: `schemas.ts` (the single source of truth for the five statuses `backlog`, `ready`, `in_progress`, `in_review`, `done`, plus ticket types, priorities, log kinds, and the `<TICKET_KEY>.T<N>` task-key rule), `handoff_parser.ts` (parses the literal `Ticket N:`/label format the `handoff` skill emits), `cycle_guard.ts` (`wouldCreateDependencyCycle`), `blocker_meta.ts` (derived `blocks`/`isBlocker`/`isBlocked` metadata), `sprint_queue.ts` (sprint ranking and completion labels).
- `packages/vault-store/src/`: `markdown.ts` owns the note layout (filenames, tags, task lines, sections); `bases.ts` renders `Board.base` and `Board Overview.base`; `store.ts` exposes `ObsidianVaultStore` with `ensureInitialized`, `listProjects`, `getBoard`, `updateTask`, `importHandoff`, `getTicketSpec`, `recordExternalTaskCompletion`, and the sprint/project lifecycle operations.
- `packages/dsh-plugin/`: `index.js` registers the bundle (`@local/dsh-vibeboard-obsidian:board` via `cordis.patch.yml`, with no vault config pinned), the ten tools, the routes, the Pull loop, and the watcher; `views.js` provides the pull task selection (`nextPullTask`), the worker and verifier prompts, and the board/pull view shaping; `engine.js` adapts vault snapshots to those views and owns `runtime.json`.

The ten tools (details in the [root README](../README.md)): `vibeboard_board`, `vibeboard_metrics`, `vibeboard_import`, `vibeboard_spec`, `vibeboard_update`, `vibeboard_verify`, `vibeboard_blocker`, `vibeboard_sprint`, `vibeboard_project`, and `vibeboard_pull`.

## How state lives in the vault

All board content is plain Markdown/YAML notes inside the dedicated vault (resolution order: plugin row config `vaultPath` > `VIBEBOARD_VAULT_PATH` > `<home>/Vibeboard-DSH`; see [configuration.md](configuration.md)):

```text
<vault>/
|-- Board Overview.base          # vault-wide Bases view (opened in Obsidian)
|-- _project.md                  # optional: a project can live at the vault root
|-- <project-slug>/              # one folder per project
    |-- _project.md              # project state (YAML frontmatter + body)
    |-- Board.base               # project-scoped Bases view
    |-- Sprints/<sprint-id>.md   # one note per sprint
    |-- Tickets/<TICKET-KEY>.md  # one note per ticket
    |-- Attachments/             # ticket attachments (kept with a .keep file)
    `-- Legacy Activity Log.md   # only after a legacy migration
```

A project is any folder at the vault root (or one level down) whose `_project.md` parses; the store indexes those folders. The vault root's `Board Overview.base` is the only file allowed outside project folders in a fresh vault (the migration emptiness check relies on this).

### Note format

Every note is YAML frontmatter plus a Markdown body. A ticket note carries the machine state in frontmatter (`id`, `project_id`, `sprint_id`, `ticket_key`, `title`, `type`, `priority`, `status`, `position`, `claimed_by`, `source`, `blocked_by` wikilinks, `external_blockers`, `files`, `contracts`, `created_at`, `updated_at`, `tags`) and the human-readable state in sections:

- `# <TICKET-KEY>: <title>` heading,
- `## Tasks` - one Markdown checkbox line per task (`- [x] **VB-1.T2**: title ...`) carrying a `<!-- vb:task ... -->` metadata comment with the task id, order, blockers, completion time, and verifier verdict fields; an optional task-scoped `Verify:` renders as an indented line under its task, and a saved handoff delta renders as a blockquote under its task line,
- `## Precheck`, `## Verify`, `## Guard`, `## Notes` (a scratch space whose edits are preserved verbatim),
- `## Activity Log` - the ticket's status, claim, task, delta, comment, and system entries,
- plus custom sections such as `## Context` (the handoff `Context:` budget label, hydrated into task specs).

Notes are tagged by kind: `vibeboard/project`, `vibeboard/sprint`, `vibeboard/ticket`, and `vibeboard/<KEY PREFIX>` (for example `vibeboard/VB`). Sprint notes and the project note follow the same frontmatter-plus-body pattern.

### Bases views

Bases is a core Obsidian capability, so the generated `.base` files open natively in Obsidian; the plugin only writes them. `Board Overview.base` at the vault root offers **All Tickets** and **In Progress** table views; each project's `Board.base` offers **Board**, **Status**, and **Priority** views. Both filter on the `vibeboard/ticket` tag and show the columns `ticket_key`, `title`, `status`, `priority`, `claimed_by`, `sprint_id`, `blocked_by`. The generators are deterministic, so re-running them produces no diff churn.

## Runtime state outside the vault

The runtime directory (default `<DSH home>/vibeboard-obsidian`, where `<DSH home>` is the trimmed `DSH_HOME` environment variable or `<home>/.dsh` when it is unset; see [configuration.md](configuration.md)) holds everything that is *not* board content:

- `runtime.json` - the active Pull (scope, ticket keys, current task, session pointer, verifier marker, workspace/model, per-task retry budget), the finished-run history, and the migration record. It is machine-local orchestration state and is never written into the vault.
- `locks/` - transient lockfiles that serialize vault writes (a stale lock is reclaimed after 30 seconds).
- `backups/` - file backups written by the vault engine before overwriting a note.
- `archive/` - migration backups (`legacy-board-<timestamp>.json`), archived legacy Pull runs (`legacy-pulls-<timestamp>.json`), and the archive baseline that `vibeboard_metrics` reads.

The engine writes `runtime.json` atomically (temp file plus rename) behind a serialized queue. Keeping this directory outside the vault keeps the vault pure, editable, and sync-safe; the reasoning is detailed in [configuration.md](configuration.md).

Portability: all path handling is Node-only and platform-aware - vault paths are case-folded on Windows only, and the vault engine's external state directory (used when no explicit `stateDir` is passed) resolves to `<home>/.vibeboard` outside Windows (never a temp directory) - so the same code runs unchanged on Windows, macOS, and Linux.

## The watcher and external Obsidian edits

Because the vault is the single source of truth and both the DSH sidebar and Obsidian can write to it, the plugin runs a periodic vault watcher (about every 2 seconds) and compares a structural fingerprint of the board snapshots. When it sees a change:

- Valid edits made in Obsidian (checkboxes, status, title, priority) update the sidebar view and can advance an active Pull.
- A task ticked in Obsidian is recorded as `Completed <task> in Obsidian` with actor `human`; if it was the last open task, the ticket moves to `done`. Human/Obsidian completions need no handoff delta (see [pull-and-verification.md](pull-and-verification.md)).
- Malformed notes, conflict copies, or partial saves pause an active Pull with an error instead of guessing; sync conflict copies are detected by filename and ignored - they are never modified.

This is also how a Pull keeps working when a human reorders the board mid-run: the watcher re-reads the vault, and the orchestrator advances from the current board state.

## Optional legacy migration

If an old JSON board (`board.json`, default `<DSH home>/vibeboard/board.json`, configurable via `legacyBoardPath` / `VIBEBOARD_LEGACY_BOARD`) exists and the vault is empty, the first-run panel offers **Preview migration** with project/sprint/ticket/task/log/pull counts. Migration is one-time and runs under the vault lock:

- It copies the old board to `<runtimeDir>/archive/legacy-board-<timestamp>.json` before writing anything to the vault.
- It writes projects, sprints, tickets, tasks, four-line handoff deltas, Context budgets, and ticket activity logs as vault notes, plus `Board Overview.base` and each project's `Board.base`.
- It archives the legacy Pull runs to `<runtimeDir>/archive/legacy-pulls-<timestamp>.json`; an active legacy Pull is recorded as cancelled because old sessions are not resumed across the migration.
- It refuses a non-empty vault and never overwrites existing notes (a collision aborts with `CONFLICT`).
- It leaves the old `board.json` untouched until you explicitly migrate; afterwards the old board remains only as a migration source and rollback backup.

The migration record (`runtime.json`'s `migration` field) makes the offer one-time: once applied, the preview reports it as applied and the non-empty vault blocks a rerun. More cautions live in [configuration.md](configuration.md) and [installation.md](installation.md).

## The planning loop around the board

Two workflow skills ship in `skills/` and feed the board: `grill-me` locks decisions before coding, and `handoff` turns them into board-compatible tickets - imported through `vibeboard_import` when the plugin is loaded, emitted as plain Markdown when it is not. Pull orchestration then runs those tickets one task per fresh session. The skills are optional: the plugin loads and all `vibeboard_*` tools work without them. See [skills.md](skills.md) and [pull-and-verification.md](pull-and-verification.md).

## See also

- [README.md](../README.md) - canonical overview, tool table, limitations.
- [installation.md](installation.md) - install, configure, and verify steps.
- [configuration.md](configuration.md) - every setting, environment variable, and default.
- [pull-and-verification.md](pull-and-verification.md) - the gates, the Pull loop, the verifier station, and the handoff delta.
- [skills.md](skills.md) - the bundled `grill-me` and `handoff` skills.
