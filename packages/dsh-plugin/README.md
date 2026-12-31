# @local/dsh-vibeboard-obsidian - developer reference

**The [root README](../../README.md) is the canonical user guide.** This page is a short developer reference for the plugin package; it does not replace the guides in [docs/](../../docs/).

## Package

- Package name: `@local/dsh-vibeboard-obsidian` (version `0.2.0`, private, MIT).
- Bundle registration: [`cordis.patch.yml`](cordis.patch.yml) inserts `@local/dsh-vibeboard-obsidian:board` with no pinned config, so the vault path comes from configuration, environment, or the default.
- Compatibility contracts (keep unchanged): the plugin ID, the ten `vibeboard_*` tool names below, the vault schema, the one-time legacy migration, and the Pull behavior.
- Dependencies: the `@vibeboard/shared` and `@vibeboard/vault-store` workspace packages only.

## Layout

| File | Responsibility |
| --- | --- |
| `index.js` | Host: tool registration, HTTP routes, Pull orchestrator + verifier station, vault watcher. |
| `engine.js` | Board core: DoR/delta/blocker gates, `runtime.json`, vault-path resolution. |
| `views.js` | Pull task selection, worker/verifier prompts, view shaping. |
| `migration.js` | One-time legacy `board.json` migration. |
| `metrics.js` | Read-only factory metrics. |
| `client.js` | Sidebar panel (web client). |
| `test/` | `run.mjs` runs the engine, migration, host, and client tests. |

## The ten tools

`vibeboard_board`, `vibeboard_metrics`, `vibeboard_import`, `vibeboard_spec`, `vibeboard_update`, `vibeboard_verify`, `vibeboard_blocker`, `vibeboard_sprint`, `vibeboard_project`, `vibeboard_pull`.

## Configuration keys

Row config (camelCase) and environment variables; the first non-empty value wins (config > env > default):

| Key | Environment variable | Default |
| --- | --- | --- |
| `vaultPath` | `VIBEBOARD_VAULT_PATH` | `<home>/Vibeboard-DSH` |
| `runtimeDir` | `VIBEBOARD_RUNTIME_DIR` | `<DSH home>/vibeboard-obsidian` |
| `legacyBoardPath` | `VIBEBOARD_LEGACY_BOARD` | `<DSH home>/vibeboard/board.json` |

Full reference: [docs/configuration.md](../../docs/configuration.md). Placeholder template: [examples/vibeboard.config.example.yml](../../examples/vibeboard.config.example.yml).

## Build and test

From the repository root (Node 24 LTS; shell-neutral commands):

```bash
npm ci
npm run build      # compiles @vibeboard/shared and @vibeboard/vault-store
npm run typecheck  # typechecks both packages and checks this one
npm test           # includes this package's tests (node test/run.mjs)
```

Plugin tests only: `npm run check --workspace=@local/dsh-vibeboard-obsidian`.

## Canonical docs

- [Root README](../../README.md) - canonical user guide: install, usage, the tool table, limitations.
- [docs/installation.md](../../docs/installation.md) - install and first run.
- [docs/configuration.md](../../docs/configuration.md) - every setting, environment variable, and default.
- [docs/architecture.md](../../docs/architecture.md) - data flow and package responsibilities.
- [docs/pull-and-verification.md](../../docs/pull-and-verification.md) - gates, the Pull loop, the verifier station, and the handoff delta.
- [docs/troubleshooting.md](../../docs/troubleshooting.md) - diagnosis and limitations.
- [docs/skills.md](../../docs/skills.md) and [skills/README.md](../../skills/README.md) - the bundled `grill-me` and `handoff` skills.
