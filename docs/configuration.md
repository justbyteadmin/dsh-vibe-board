# Configuration

Reference for every Vibe Board setting, environment variable, and default, plus the vault-choice guidance and why runtime state stays outside the vault. Install steps: [installation.md](installation.md). Overview and usage: [README.md](../README.md).

## Settings at a glance

| Plugin row config key | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `vaultPath` | `VIBEBOARD_VAULT_PATH` | `<home>/Vibeboard-DSH` | Root of the dedicated Obsidian vault that stores all board content. |
| `runtimeDir` | `VIBEBOARD_RUNTIME_DIR` | `<DSH home>/vibeboard-obsidian` | DSH-local runtime state: `runtime.json`, locks, backups, and Pull/migration archives. |
| `legacyBoardPath` | `VIBEBOARD_LEGACY_BOARD` | `<DSH home>/vibeboard/board.json` | Old JSON board to migrate from (optional, one-time). |

Notes:

- The config keys are camelCase in the plugin row (`vaultPath`, `runtimeDir`, `legacyBoardPath`); the environment variables are the uppercase names above.
- Empty or whitespace-only values are ignored at every level.
- The plugin reads `process.env` when the plugin is applied, so environment-variable changes take effect only after DSH restarts and the bundle is applied again in a new session.

## Precedence: config > environment > default

For each setting, the first non-empty value wins:

1. the plugin row configuration (`vaultPath`, `runtimeDir`, `legacyBoardPath`),
2. the matching environment variable (`VIBEBOARD_VAULT_PATH`, `VIBEBOARD_RUNTIME_DIR`, `VIBEBOARD_LEGACY_BOARD`),
3. the built-in default.

## DSH home and the default runtime paths

The DSH home resolves as:

1. a non-empty trimmed `DSH_HOME` environment variable,
2. otherwise `<home>/.dsh` (`%USERPROFILE%\.dsh` on Windows).

Defaults derived from it:

- Runtime directory: `<DSH home>/vibeboard-obsidian`.
- Legacy board: `<DSH home>/vibeboard/board.json`.

The vault default `<home>/Vibeboard-DSH` does not depend on `DSH_HOME`.

## Example: plugin row configuration

The template in [examples/vibeboard.config.example.yml](../examples/vibeboard.config.example.yml) (values are placeholders - never real paths):

```yaml
- insert:
    - id: '@local/dsh-vibeboard-obsidian:board'
      name: '@local/dsh-vibeboard-obsidian'
      config:
        vaultPath: 'C:/Users/your-name/Documents/Vibeboard-DSH'
        runtimeDir: 'C:/Users/your-name/.dsh/vibeboard-obsidian'
        legacyBoardPath: 'C:/Users/your-name/.dsh/vibeboard/board.json'
```

The shipped [packages/dsh-plugin/cordis.patch.yml](../packages/dsh-plugin/cordis.patch.yml) registers the bundle without a pinned `vaultPath`, so the vault path comes from your configuration, your environment, or the default.

## Example: environment variables

For the current session, before starting DSH (POSIX shells such as bash, zsh, or sh):

```sh
export VIBEBOARD_VAULT_PATH="$HOME/Vibeboard-DSH"
export VIBEBOARD_RUNTIME_DIR="$HOME/.dsh/vibeboard-obsidian"
export VIBEBOARD_LEGACY_BOARD="$HOME/.dsh/vibeboard/board.json"
```

To persist them, append the same export lines to your shell profile (`~/.bashrc`, `~/.zshrc`, or the equivalent for your shell) so every new shell session sees them.

### Optional Windows PowerShell example

PowerShell is optional; nothing in the setup requires it. To set the same three variables for the current PowerShell session:

```powershell
$env:VIBEBOARD_VAULT_PATH = "$HOME/Vibeboard-DSH"
$env:VIBEBOARD_RUNTIME_DIR = "$HOME/.dsh/vibeboard-obsidian"
$env:VIBEBOARD_LEGACY_BOARD = "$HOME/.dsh/vibeboard/board.json"
```

Optional: persist as Windows user environment variables so every DSH launch sees them (repeat once per variable):

```powershell
[Environment]::SetEnvironmentVariable('VIBEBOARD_VAULT_PATH', "$HOME/Vibeboard-DSH", 'User')
```

> **Note about `.env`:** [.env.example](../.env.example) is a template with the same placeholder values, and `.env` is gitignored. The plugin does not read `.env` files; it reads the environment of the DSH process. Set real environment variables instead of relying on a `.env` loader.

## Use a dedicated local vault

- The vault should be its own local folder, used only for Vibe Board. The default `<home>/Vibeboard-DSH` is created on demand.
- Never point it at another application's live vault, an existing personal Obsidian vault, or a network/cloud folder that another tool may touch.
- Do not put runtime files inside the vault (see below).
- The vault holds only board content: projects, sprints, tickets, tasks, logs, and the Bases files (`Board Overview.base`, per-project `Board.base`).
- If you point the plugin at an existing vault that already has content, be careful: the legacy migration refuses non-empty vaults, and the plugin owns its own folders inside the dedicated vault.

## Why runtime and locks stay outside the vault

The vault is user-facing Obsidian content: it is meant to be opened, edited in Obsidian, and optionally synced with your own tooling. Runtime state is deliberately kept in a separate directory:

- **`runtime.json` is machine-local orchestration state** (the active Pull, session pointers). It is meaningless on another machine, and syncing it would carry one machine's live state onto another.
- **Lockfiles are transient** coordination artifacts. They must not be treated as notes, opened in Obsidian, or synced.
- **Backups and archives are not board content.** Migration backups and archived Pull runs belong next to the runtime state, not in the vault.
- The vault is the user's content, not a state directory. Keeping `runtimeDir` outside keeps the vault clean, editable, and sync-safe.

## What lives in the runtime directory

The runtime directory (default `<DSH home>/vibeboard-obsidian`) holds:

- `runtime.json` - the active Pull state and session pointers.
- Lockfiles - transient locks that coordinate writes.
- Backups - file backups written by the vault engine.
- `archive/` - Pull and migration archives, including the `legacy-board-<timestamp>.json` backup taken during migration and archived legacy Pull runs.

## Legacy board migration (optional, one-time)

When `legacyBoardPath` points at an existing `board.json` and the vault is empty, the first-run panel offers **Preview migration** with project/sprint/ticket/task/log/pull counts. Behavior and cautions:

- Migration is one-time.
- Before writing anything to the vault, it copies the old board to `<runtimeDir>/archive/legacy-board-<timestamp>.json`.
- It refuses a non-empty vault.
- It leaves the old `board.json` untouched until you explicitly migrate; afterwards the old board remains only as a migration source and rollback backup.
- Legacy Pull runs are archived under `archive/`, and an active legacy Pull is recorded as cancelled because old sessions are not resumed.

## Placeholders, not real paths

Every path in this document, in [examples/vibeboard.config.example.yml](../examples/vibeboard.config.example.yml), and in [.env.example](../.env.example) is a placeholder (`C:/Users/your-name/...`) or fictional. Never commit real local paths, `.env` files, vault or runtime data, logs, or tokens; `.env` is gitignored and the templates stay placeholder-only.

## See also

- [installation.md](installation.md) - install, configure, and verify steps.
- [README.md](../README.md) - overview and usage.
- [packages/dsh-plugin/README.md](../packages/dsh-plugin/README.md) - plugin internals.
- [skills.md](skills.md) - the bundled workflow skills.
