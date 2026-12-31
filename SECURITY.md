# Security Policy

## Supported versions

Vibe Board has no versioned releases: the workspace packages are private (version `0.2.0`) and the repository carries no release tags or backport branches. **Only the latest state of the `main` branch is supported.** Reproduce against current `main` before reporting.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.** Use GitHub's private vulnerability reporting for this repository: open the **Security** tab and choose **Report a vulnerability**. If you cannot reach the Security tab (for example, before the public mirror is published), contact the maintainer directly through the account named in [LICENSE](LICENSE) and [package.json](package.json).

Include in your report:

- The affected commit or version (current `main` HEAD if unsure).
- A reproduction using **fictional demo data** - never real vault contents, tokens, API keys, session logs, or personal paths.
- The impact you observed: what an attacker gains, or what data is exposed or corrupted.
- Your environment (DSH, Obsidian, Node, OS) if relevant.

## Scope

In scope:

- The DSH plugin bundle (`packages/dsh-plugin`): its tools, HTTP routes, Pull orchestrator, and vault watcher.
- The vault engine (`packages/vault-store`): note serialization, lockfiles, backups, and conflict handling.
- Shared schemas and parsers (`packages/shared`).

The project is **local-first**: board data is stored only in your configured local Obsidian vault and the DSH-local runtime directory. There is no telemetry, analytics, cloud sync, or hosting, and no network service to attack beyond DSH's own plugin host and the local filesystem. Out of scope: vulnerabilities in DeepSeek Harness, Obsidian, Node.js, or npm themselves - report those to those projects, unless Vibe Board itself is the cause.

## Handling

The project is provided as-is under the MIT license. There is **no bug bounty and no SLA**; security responses are best-effort with no guaranteed timeline. Please give maintainers time to assess and fix before any disclosure, and do not publish exploits while a fix is in progress.

## Guidance for users

- Keep secrets out of environment files and commits: `.env` is gitignored and the shipped templates ([.env.example](.env.example), [examples/vibeboard.config.example.yml](examples/vibeboard.config.example.yml)) contain placeholders only. The plugin reads the DSH process environment (`VIBEBOARD_VAULT_PATH`, `VIBEBOARD_RUNTIME_DIR`, `VIBEBOARD_LEGACY_BOARD`), not `.env` files.
- Never commit or share real vault or runtime data. The vault is plain Markdown/YAML you own; the runtime directory holds machine-local orchestration state, locks, backups, and archives. Share either only knowingly, and redact first.
- Point `vaultPath` only at a dedicated local vault - never at another application's live vault or a synced cloud folder (see [docs/configuration.md](docs/configuration.md)).

## See also

- [CONTRIBUTING.md](CONTRIBUTING.md) - issue/PR rules, including the no-private-data policy.
- [README.md](README.md) - canonical overview and the Security and privacy section.
- [docs/configuration.md](docs/configuration.md) - vault/runtime settings and what lives where.
- [docs/architecture.md](docs/architecture.md) - component layout and data flow.
