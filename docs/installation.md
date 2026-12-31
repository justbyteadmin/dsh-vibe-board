# Installation

This guide installs the Vibe Board plugin bundle into DeepSeek Harness (DSH), configures a dedicated local Obsidian vault, and opens the board in Obsidian. Every command is a shell-neutral git/npm/node command that works on Windows, macOS, and Linux.

- Full settings reference (every key, environment variable, and default): [configuration.md](configuration.md)
- Overview, usage, and limitations: [README.md](../README.md)

## Prerequisites

- **DeepSeek Harness (DSH)** with local bundle/plugin support.
- **Obsidian with Bases** - Bases is a core Obsidian capability; the board's `.base` views open in Obsidian.
- **Git** for cloning the repository.
- **Node 24 LTS** + npm - the CI-tested baseline for `npm ci`, `npm run build`, `npm run typecheck`, and `npm test`, on Windows, macOS, and Linux. Node 22 is additionally tested on Linux (ubuntu-latest) only.

## 1. Clone and build

Run every command from the clone root in your shell. This mirrors the sequence in the [root README](../README.md).

```bash
git clone https://github.com/justbyteadmin/dsh-vibe-board.git
cd dsh-vibe-board
npm ci
npm run build
npm run typecheck
npm test
```

The build must have run before you add the bundle to DSH.

## 2. Add the bundle to DSH

Then add this repository's `packages/dsh-plugin` directory by absolute path, either way:

1. **UI:** in DSH, open **Plugins -> Add plugin** and pick the absolute path to `packages/dsh-plugin` inside your clone (for example `C:/Users/your-name/dsh-vibe-board/packages/dsh-plugin`).
2. **Agent fallback:** from a fresh DSH session, ask the agent to run `plugin_manager` `install_bundle` on that same path.

The bundle registers as `@local/dsh-vibeboard-obsidian:board` and ships without a pinned `vaultPath`, so the vault path comes from your configuration or environment (step 3).

Installing adds the bundle but leaves it **Off**: click **Enable now** in the Installed dialog, or open the **Ticket board** row under **Installed** and click **Enable**, and wait until the plugin shows **Running**.

After the bundle is added, start a **new** DSH session: a session opened before the install does not see the bundle.

## 3. Choose a dedicated local vault

The vault is the Obsidian folder that stores all board content. Use a **dedicated local vault**:

- Its own local folder, used only for Vibe Board. The default `<home>/Vibeboard-DSH` (for example `C:/Users/your-name/Vibeboard-DSH`) is created on demand.
- Never point it at another application's live vault, an existing personal Obsidian vault, or a network/cloud folder that another tool may touch.
- Do not put runtime files inside the vault. Runtime state, locks, backups, and archives live in the DSH-local runtime directory, outside the vault - by default `<DSH home>/vibeboard-obsidian`, where `<DSH home>` is the trimmed `DSH_HOME` environment variable or `<home>/.dsh` when it is unset. [configuration.md](configuration.md) explains why.
- If you point the plugin at an existing vault that already has content, be careful: the legacy migration refuses non-empty vaults, and the plugin owns its own folders inside the dedicated vault.

## 4. Configure the vault path

The vault path resolves in this order (the first non-empty value wins):

1. `vaultPath` in the plugin row configuration,
2. the `VIBEBOARD_VAULT_PATH` environment variable,
3. `<home>/Vibeboard-DSH` (the default).

### Option A: plugin row configuration

Copy the block from [examples/vibeboard.config.example.yml](../examples/vibeboard.config.example.yml) into your DSH profile patch and adjust the placeholder paths:

```yaml
- insert:
    - id: '@local/dsh-vibeboard-obsidian:board'
      name: '@local/dsh-vibeboard-obsidian'
      config:
        vaultPath: 'C:/Users/your-name/Documents/Vibeboard-DSH'
        runtimeDir: 'C:/Users/your-name/.dsh/vibeboard-obsidian'
        legacyBoardPath: 'C:/Users/your-name/.dsh/vibeboard/board.json'
```

Setting `vaultPath` here pins the vault in configuration; `runtimeDir` and `legacyBoardPath` are optional. If you omit `vaultPath`, `VIBEBOARD_VAULT_PATH` or the default `<home>/Vibeboard-DSH` applies (see [configuration.md](configuration.md)).

### Option B: environment variables

Set the following environment variables for the DSH process before starting DSH (values are placeholders):

```text
VIBEBOARD_VAULT_PATH=C:/Users/your-name/Documents/Vibeboard-DSH
VIBEBOARD_RUNTIME_DIR=C:/Users/your-name/.dsh/vibeboard-obsidian
VIBEBOARD_LEGACY_BOARD=C:/Users/your-name/.dsh/vibeboard/board.json
```

Set them however your platform provides process environment variables (for example, your shell environment or user environment variables), so the DSH process sees them at launch. The plugin reads `process.env` when the plugin is applied, so after changing environment variables, restart DSH and start a new session.

> **Note about `.env`:** [.env.example](../.env.example) is a template with the same placeholders, and `.env` is gitignored. The plugin does not read `.env` files - it reads the environment of the DSH process - so set real environment variables as shown above rather than relying on a `.env` loader.

## 5. Verify the plugin loaded

1. Start a **new** DSH session (or restart DSH after configuration or environment changes).
2. Open **Ticket board** in the DSH sidebar.
3. If the panel does not appear: make sure `npm run build` ran in the clone, then start another new session.

## 6. Open the vault in Obsidian

1. Open the configured vault folder as a vault in Obsidian.
2. Use `Board Overview.base` at the vault root and each project's `Board.base` as the Bases views.
3. Board data is plain Markdown/YAML notes, so you can edit it directly in Obsidian: the plugin's vault watcher (about every 2 seconds) picks up valid edits. Malformed notes or conflict copies pause an active Pull instead of guessing.

A capture of the board UI with fictional demo data is in the [screenshot gallery](assets/screenshots/README.md).

## Optional: migrate a legacy `board.json`

If an old JSON board exists at `legacyBoardPath` and the vault is empty, the first-run panel offers **Preview migration** with project/sprint/ticket/task/log/pull counts. Migration is one-time:

- It copies the old board to `<runtimeDir>/archive/legacy-board-<timestamp>.json` before writing anything to the vault.
- It refuses a non-empty vault.
- It leaves the old `board.json` untouched until you explicitly migrate; afterwards the old board remains only as a migration source and rollback backup.
- Legacy Pull runs are archived under `archive/`, and an active legacy Pull is recorded as cancelled because old sessions are not resumed.

## Next steps

- Full settings reference, precedence, and runtime-directory details: [configuration.md](configuration.md)
- Plugin internals: [packages/dsh-plugin/README.md](../packages/dsh-plugin/README.md)
- Workflow skills (`grill-me`, `handoff`): [skills/README.md](../skills/README.md) and [skills.md](skills.md)
- Root README (overview and usage): [README.md](../README.md)
