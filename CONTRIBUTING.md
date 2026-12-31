# Contributing

Thanks for your interest in improving Vibe Board. This page covers the development setup, repository conventions, the commit-message standard, and what may and may not appear in issues and pull requests. The canonical user guide is the [root README](README.md); the [docs/](docs/) folder holds the installation, configuration, architecture, Pull/verification, skills, and troubleshooting guides.

## Development setup

The CI-tested baseline is Node 24 LTS + npm on Windows, macOS, and Linux (Node 22 is additionally tested on Linux only), with Obsidian (Bases), Git, and DeepSeek Harness. Commands are shell-neutral and run from the clone root:

```bash
git clone https://github.com/justbyteadmin/dsh-vibe-board.git
cd dsh-vibe-board
npm ci
npm run build
npm run typecheck
npm test
```

- `npm ci` installs the workspace dependencies from the committed lockfile.
- `npm run build` compiles `packages/shared` and `packages/vault-store` (TypeScript -> `dist/`).
- `npm run typecheck` type-checks both packages and runs the plugin checks.
- `npm test` runs the shared and vault-store suites (vitest) plus the plugin test suite (`node test/run.mjs`: engine, migration, host, and client tests).

To iterate on one workspace: `npm run build --workspace=@vibeboard/vault-store`, `npm test --workspace=@vibeboard/shared`, or `npm run check --workspace=@local/dsh-vibeboard-obsidian` for the plugin tests only.

## Workspace layout and conventions

```text
packages/shared       @vibeboard/shared            Zod schemas, handoff parser, cycle guard, sprint queue
packages/vault-store  @vibeboard/vault-store       Obsidian vault engine: serializers, Bases, fs-safe I/O
packages/dsh-plugin   @local/dsh-vibeboard-obsidian  DSH plugin: tools, sidebar, Pull orchestrator, migration
```

- **Node ESM** throughout: every package sets `"type": "module"`; `shared` and `vault-store` are TypeScript compiled to `dist/`, the plugin is plain ESM JavaScript.
- **npm workspaces** (`packages/*`); the dependency direction is one-way: `dsh-plugin` -> `vault-store` -> `shared`.
- The Zod schemas in `packages/shared` are the single source of truth for statuses, ticket/task shapes, and the `<TICKET_KEY>.T<N>` task-key rule; the vault note format lives in `packages/vault-store/src/markdown.ts`.
- All vault reads and writes go through `@vibeboard/vault-store` (fs-safe I/O, lockfiles, backups, conflict copies). Keep it that way.
- **Compatibility contracts - do not change casually:** the plugin ID and bundle registration (`@local/dsh-vibeboard-obsidian:board`), the ten `vibeboard_*` tool names, the vault schema, the one-time legacy migration, and the Pull behavior. These keep the handoff skill, Pull prompts, and migrated boards working.
- Cross-platform: CI runs on ubuntu-latest, windows-latest, and macos-latest with Node 24 (plus Node 22 on ubuntu-latest only); keep changes shell-neutral and test on the platforms you can reach.

## Commit-message standard

Every commit follows the standard below:

```text
<type>(<scope>): <imperative summary> [(<TICKET_KEY>)]

- <concrete change>
- <concrete change>
```

- Subject at most 72 characters, Conventional Commit type (`feat`, `fix`, `refactor`, `test`, `docs`, `chore`, ...), imperative mood, no trailing period.
- Ticket-linked work appends the key at the end, e.g. `docs(support): add support docs and plugin README (VIBEBOAR-5.T4)`.
- A blank line, then 1-5 `- ` bullets on consecutive lines (no blank line between them), each naming concrete files, symbols, or behavior changes. No "misc fixes".
- Stage scoped: `git add <the files for this change>`; never a blind `git add -A` when unrelated work is in progress.
- One logical change per commit; never force-push or rewrite published history.

## Issues and pull requests: no private data

This project is local-first and contributors work with real vaults. Keep private data out of everything you post:

- **Never paste** real vault contents (ticket notes, logs, attachments), personal absolute paths or usernames, tokens or API keys, DSH session logs, or screenshots containing real data.
- Use **fictional demo data** (the style of the [screenshot gallery](docs/assets/screenshots/README.md)) or redact aggressively. Config examples in this repository use placeholders like `C:/Users/your-name/...`.
- Keep reproductions minimal and runnable from a clean clone; reference commit SHAs, not machine-specific state.
- **Vulnerabilities are never reported in public issues.** Follow [SECURITY.md](SECURITY.md) and use the repository's private vulnerability reporting.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT license](LICENSE) (Copyright (c) 2026 justbyteadmin). The repository has no contributor license agreement (CLA) and no bounty program; do not claim either.
