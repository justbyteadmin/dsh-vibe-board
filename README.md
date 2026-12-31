# Ticketboard — Obsidian edition

Native DeepSeek Harness Ticketboard rebuilt over a dedicated local Obsidian vault, keeping the DSH sidebar, `vibeboard_*` tools, and fresh-session Pull orchestration.

## Quick start

```bash
npm install
npm run build
npm run typecheck
npm test
```

Plugin bundle: `packages/dsh-plugin` (see its README for configuration, migration, Pull semantics, and cutover).

Default paths:
- Vault: resolved as config `vaultPath` → `VIBEBOARD_VAULT_PATH` → `<home>/Vibeboard-DSH`
- DSH-local runtime/locks/backups/Pull archive: `%DSH_HOME%/vibeboard-obsidian`
- Legacy board to migrate: `%DSH_HOME%/vibeboard/board.json`

No board data is written to `board.json` after cutover; the old board is a migration source and rollback backup only.
