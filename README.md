<p align="center">
  <img src="docs/assets/logo.svg" alt="Vibe Board" width="88" />
</p>

<h1 align="center">Vibe Board</h1>

<p align="center">
  Obsidian-backed Ticketboard for <strong>DeepSeek Harness (DSH)</strong> — projects, sprints, tickets, tasks, blockers, and handoff deltas stored as Markdown/YAML notes in a dedicated local Obsidian vault, with Bases views and fresh-session Pull orchestration driven from the DSH sidebar.
</p>

---

Cross-platform (Windows, macOS, and Linux) and provided as-is under the MIT license. All board data stays on your machine: there is no telemetry, analytics, cloud sync, or hosting.

## What is Vibe Board

Vibe Board turns a dedicated local Obsidian vault into a ticket board that DeepSeek Harness can drive. It ships as a DSH bundle (`@local/dsh-vibeboard-obsidian`) plus two npm workspace packages, and it keeps the behavior of the native Ticketboard:

- the **Ticket board** panel in the DSH sidebar,
- the ten `vibeboard_*` tools,
- **Pull** orchestration that runs one task per fresh DSH session,
- an optional one-time migration from the old JSON board (`board.json`).

Because board state is plain Markdown/YAML, Obsidian is a first-class editor: you can work the board in the DSH sidebar, in Obsidian (Bases views), or both.

## What it does

- Stores projects, sprints, tickets, tasks, blockers, four-line handoff deltas, and activity logs as Obsidian Markdown/YAML notes.
- Provides Bases views: `Board Overview.base` at the vault root and `Board.base` per project, viewed in Obsidian.
- Imports handoff-style ticket Markdown into a project/sprint via `vibeboard_import`.
- Tracks statuses, claims, task progress, blockers (with cycle and cross-project guards), and sprint/project lifecycles.
- Runs the Pull loop: whole-ticket or whole-sprint pulls, one task per fresh DSH session, model and workspace choice, pause/resume/cancel.
- Runs a verifier station for task-scoped `Verify` steps and each ticket's final `Verify`: a fresh verifier session records an independent pass/fail verdict via `vibeboard_verify`.
- Reports read-only factory metrics per project and ticket type via `vibeboard_metrics`.
- Picks up valid edits made in Obsidian through a periodic vault watcher (~2 s).
- Migrates a legacy `board.json` once, with a backup, and refuses to run against a non-empty vault.

## How it works

```text
+----------------------------------------------------------------+
| DeepSeek Harness (DSH)                                         |
|   Vibe Board plugin bundle: @local/dsh-vibeboard-obsidian      |
|   Ticket board sidebar panel -> ten vibeboard_* tools          |
|   fresh-session Pull orchestrator, vault watcher (~2 s)        |
+----------------------------------------------------------------+
                                 |
                                 v
+----------------------------------------------------------------+
| @vibeboard/vault-store vault engine                            |
|   shared schemas & handoff parser: @vibeboard/shared           |
|   Markdown/YAML serializers, Bases files, fs-safe I/O          |
+----------------------------------------------------------------+
                                 |
                                 v
+----------------------------------------------------------------+
| Dedicated Obsidian vault                                       |
|   Board Overview.base, <project>/Board.base                    |
+----------------------------------------------------------------+

Kept outside the vault: the DSH-local runtime directory holds
runtime.json, locks, backups, and Pull archives
(<DSH home>/vibeboard-obsidian by default).
```

Three npm workspaces:

- `packages/shared` - Zod schemas, handoff parser, blocker/cycle utilities.
- `packages/vault-store` - the Obsidian vault engine: YAML/Markdown serializers, Bases files, fs-safe I/O, external lockfiles and backups.
- `packages/dsh-plugin` - the DSH Host/Client plugin: sidebar panel, ten `vibeboard_*` tools, migration, and the Pull orchestrator.

The plugin reads and writes the vault only through `@vibeboard/vault-store`. Runtime state (active Pull, session pointers), locks, backups, and archives live in the DSH-local runtime directory outside the vault, so the vault stays pure board content.

## Requirements

- **DeepSeek Harness (DSH)** with local bundle/plugin support.
- **Obsidian with Bases** - Bases is a core Obsidian capability; the board's `.base` views open in Obsidian.
- **Git** for cloning the repository.
- **Node 24 LTS** (Node.js 24) + npm - the CI-tested baseline for `npm ci`, `npm run build`, `npm run typecheck`, and `npm test`.

Tested in CI on **Windows**, **macOS**, and **Linux** with Node 24; Node 22 is additionally tested on Linux (ubuntu-latest) only. The commands in this README are shell-neutral git/npm commands.

## Install

Run every command from the clone root in your shell (Windows, macOS, or Linux).

### 1. Clone and build

```bash
git clone https://github.com/justbyteadmin/dsh-vibe-board.git
cd dsh-vibe-board
npm ci
npm run build
npm run typecheck
npm test
```

### 2. Add the bundle to DSH

The build must have run first. Then add this repository's `packages/dsh-plugin` directory by absolute path:

- In DSH, open **Plugins -> Add plugin** and pick the absolute path to `packages/dsh-plugin` inside your clone.
- Or, from a fresh DSH session, ask the agent to run `plugin_manager` `install_bundle` on that path.

The bundle registers as `@local/dsh-vibeboard-obsidian:board` with no vault config pinned. Installing adds it but leaves it **Off**: click **Enable now** in the Installed dialog (or open the **Ticket board** row under **Installed** and click **Enable**) and wait until it shows **Running**. Then reload DSH or start a new session and open **Ticket board** in the sidebar.

### 3. Configure the vault

The vault path is resolved in this order:

1. `vaultPath` in the plugin row configuration,
2. the `VIBEBOARD_VAULT_PATH` environment variable,
3. `<home>/Vibeboard-DSH` (the default).

Optional settings: `runtimeDir` - DSH-local runtime, locks, backups, and Pull archives (default `<DSH home>/vibeboard-obsidian`, environment `VIBEBOARD_RUNTIME_DIR`) - and `legacyBoardPath` - the old JSON board to migrate from (default `<DSH home>/vibeboard/board.json`, environment `VIBEBOARD_LEGACY_BOARD`). `<DSH home>` is the trimmed `DSH_HOME` environment variable, or `<home>/.dsh` when it is unset.

Placeholder templates live in [.env.example](.env.example) and [examples/vibeboard.config.example.yml](examples/vibeboard.config.example.yml). Use a dedicated local vault for this project; never point it at another application's live vault.

### 4. Open the vault in Obsidian

Open the configured vault folder as a vault in Obsidian. Use `Board Overview.base` (vault root) and each project's `Board.base` as Bases views.

## Install the skills

Two workflow skills ship in `skills/`:

- **`grill-me`** (`grillme`) - interviews you in focused rounds to lock every design, UX, auth, and edge-case decision before coding, and closes with a Decision Summary.
- **`handoff`** - turns settled decisions into right-sized, token-budgeted sprint tickets and writes them to the board.

Install both folders with `npm run install:skills` from the clone root. The installer copies `skills/grill-me` and `skills/handoff` into the DSH skills directory - `<DSH home>/skills` when the `DSH_HOME` environment variable is set, otherwise `<home>/.dsh/skills` - and is idempotent. DSH loads skills at session start, so after installing, start a **new** DSH session and confirm `/grill-me` and `/handoff` appear. The new-session check and the `/grill-me` → `/handoff` flow are described in [skills/README.md](skills/README.md).

The skills are workflow dependencies, not plugin-load requirements: the plugin loads and all `vibeboard_*` tools work without them. [docs/skills.md](docs/skills.md) explains when to use each skill.

## How to use it

The typical loop:

1. **Lock decisions** with `/grill-me` while branches are still open.
2. **Split the work** with `/handoff`: with the plugin loaded it writes tickets through `vibeboard_import`; without board tools it emits board-compatible Markdown.
3. **Work the board**: open **Ticket board** in the DSH sidebar, or edit the vault directly in Obsidian - the plugin's ~2 s watcher picks up valid edits (malformed notes or conflict copies pause an active Pull instead of guessing).
4. **Pull work**: start a whole-ticket or whole-sprint Pull; each task runs in a fresh DSH session with a workspace/model you choose (the workspace defaults to the registered workspace matching the project's repo path; there is no silent fallback). One Pull can be active or paused at a time.
5. **Close out**: agent-driven task completion requires a four-line handoff delta (`Changed / Contracts / Verified / Next/Caveats`). After a task closes, a fresh verifier runs that task's own `Verify`; the ticket-level `Verify` is added only when the last task closes. The verifier records an independent verdict via `vibeboard_verify` (the verifier actor must differ from the claimant); a `fail` verdict reopens the task and pauses the Pull with `PULL_VERIFY_FAILED`.

### Project controls in the panel

The Ticket board toolbar always shows the selected **Project** dropdown — even when the vault has only one project — alongside **New project** and **Rename project**. **New project** takes a display name plus an optional key prefix and repository path, creates the vault project folder, and switches to it. **Rename project** changes only the display name; ticket keys and the vault folder stay the same. Both use the same host operation as `vibeboard_project`.

### The ten `vibeboard_*` tools

| Tool | What it does |
| --- | --- |
| `vibeboard_board` | Board summary, including active/paused Pull state. |
| `vibeboard_metrics` | Read-only lead time, first-pass yield, rework, and human-intervention metrics per project and ticket type. |
| `vibeboard_import` | Import handoff Markdown into a project/sprint, upserting by title. |
| `vibeboard_spec` | Hydrated ticket/task prompt, including Context budgets and upstream deltas. |
| `vibeboard_update` | Claim/release, status, sprint move, tasks, handoff delta, notes, blocker override. |
| `vibeboard_verify` | Record an independent verifier pass/fail verdict with evidence on a closed task. |
| `vibeboard_blocker` | Link/unlink dependencies with cycle and cross-project guards. |
| `vibeboard_sprint` | Create/rename/complete/delete sprints. |
| `vibeboard_project` | Create/rename/delete projects. |
| `vibeboard_pull` | Start, cancel, resume, retry, and stop-session the Pull loop. |

### Legacy board migration

If an old JSON board exists and the vault is empty, the first-run panel offers **Preview migration** with project/sprint/ticket/task/log/pull counts. Migration is one-time: it writes a backup of the old board under the runtime directory's `archive/` before writing anything to the vault, refuses a non-empty vault, and leaves the old `board.json` untouched until you explicitly migrate. Afterwards the old board remains only as a migration source and rollback backup.

## Screenshots

Both captures come from an isolated demo DSH instance backed by a disposable, path-redacted copy of this repository's own DSHVIBEB board (the dsh-vibe-board project, Cross-Platform Migration sprint, tickets DSHVIBEB-1 to DSHVIBEB-4). Details and privacy notes live in the [screenshot gallery README](docs/assets/screenshots/README.md).

![Ticketboard UI with the Project dropdown set to DSHVIBEB — dsh-vibe-board, New project and Rename project buttons, Show completed sprints checked, All 4 and Done 4 chips, and four completed DSHVIBEB tickets under the Cross-Platform Migration sprint](docs/assets/screenshots/ticket-board.png)

![Ticketboard UI with ticket DSHVIBEB-1 expanded, showing its Done status, Release and Copy ticket spec buttons, three completed tasks, and the ticket invariants table (Files, Context, Precheck, Contracts, Verify, Guard)](docs/assets/screenshots/ticket-detail.png)

> The Obsidian Bases view capture is not included in this snapshot; only the two screenshots above ship with the repository.

## Troubleshooting and limitations

- **Cross-platform**: install and verification commands are shell-neutral (git/npm/node) and CI-tested on Windows, macOS, and Linux with Node 24; Node 22 is additionally tested on Linux only.
- **Provided as-is** under the MIT license: no warranty and no support SLA.
- **Local-only**: board data lives in your configured vault and the DSH-local runtime directory. There is no telemetry, analytics, cloud sync, or hosting.
- **Bases views are viewed in Obsidian**: open the configured vault folder as a vault there.
- **One active or paused Pull at a time**; a malformed note, conflict copy, or partial save pauses an active Pull instead of guessing.
- **Skills are optional**: the plugin loads and all `vibeboard_*` tools work without `grill-me` or `handoff` installed.
- **Migration is one-time** and refuses a non-empty vault; the old `board.json` is only a migration source and rollback backup.
- Only the two screenshots above ship with this snapshot; the Obsidian Bases view capture is not included.
- If the Ticket board does not appear after adding the bundle: make sure `npm run build` ran, that the plugin is enabled (it stays **Off** until you click **Enable now** or the row's **Enable**), then start a new DSH session. Plugin configuration, migration, and Pull semantics are documented in [packages/dsh-plugin/README.md](packages/dsh-plugin/README.md).

## Development

- `npm ci`, then `npm run build`, `npm run typecheck`, and `npm test` from the clone root; `npm run build` compiles `packages/shared` and `packages/vault-store`, while `npm run typecheck` and `npm test` also check `packages/dsh-plugin`.
- npm workspaces: `packages/shared` (schemas, handoff parser, blocker/cycle utilities), `packages/vault-store` (vault engine), `packages/dsh-plugin` (DSH plugin, migration, Pull orchestrator, tests).
- Node.js 24 LTS is the CI-tested baseline on Windows, macOS, and Linux; Node 22 is additionally tested on Linux (ubuntu-latest) only. The root `package.json` requires Node >= 22.
- Plugin internals: [packages/dsh-plugin/README.md](packages/dsh-plugin/README.md). Skills: [docs/skills.md](docs/skills.md) and [skills/README.md](skills/README.md).

## Security and privacy

- **Local-first**: board data is stored only in the configured local vault and the DSH-local runtime directory. There is no telemetry or analytics.
- Never commit `.env`, real vault/runtime data, logs, tokens, or personal paths. The templates ([.env.example](.env.example), [examples/vibeboard.config.example.yml](examples/vibeboard.config.example.yml)) use placeholders only, and `.env` is gitignored.
- Screenshots use only fictional demo data.
- Please report security issues privately through the repository's private vulnerability reporting; do not disclose vulnerabilities or private data in public issues.

## License

MIT - Copyright (c) 2026 justbyteadmin. See [LICENSE](LICENSE).

## Credits

- **DeepSeek Harness** - the agent platform the board plugs into (sidebar, tools, sessions).
- **Obsidian** and its core **Bases** capability - the vault format and board views.
- The bundled **grill-me** and **handoff** workflow skills.
