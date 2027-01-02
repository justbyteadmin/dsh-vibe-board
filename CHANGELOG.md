# Changelog

All notable changes to Vibe Board are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2027-01-02

### Added

- Optional task-scoped `Verify` checks across handoff parsing, vault notes, board views, hydrated specs, and migration. A task's own Verify runs when that task closes; the ticket-level Verify is the final integrated gate and runs only after the last task.
- Project controls in the Ticket board panel: the Project dropdown is always visible, and **New project** / **Rename project** use the same host operation as `vibeboard_project`.
- Handoff skill guidance for indented task Verify lines, deferred final gates, and commit SHA citations.

### Fixed

- Read `runtime.json` fresh so DSH windows see Pulls started or cancelled elsewhere, and cancel active or paused Pulls whose project, sprint, or ticket has vanished.

### Documentation

- Refreshed the repository page, screenshots, project-control guidance, and Pull/verification documentation.

## [0.1.0] - 2027-01-01

### Added

- Initial public release of Vibe Board, an Obsidian-backed ticket board for DeepSeek Harness (DSH).
- Local-first storage of projects, sprints, tickets, tasks, blockers, handoff deltas, and activity logs as Markdown/YAML notes, with generated Obsidian Bases views.
- DSH sidebar Ticket board panel, ten `vibeboard_*` tools, and a periodic vault watcher.
- Fresh-session Pull orchestration for whole tickets and sprints, with workspace/model selection, pause/resume/cancel/retry, and independent verifier sessions.
- Definition-of-ready, handoff-delta, and blocker/cycle gates plus read-only factory metrics.
- One-time migration from the legacy `board.json` with backup and rollback support.
- Cross-platform Node 24 support for Windows, macOS, and Linux (Node 22 additionally verified on Ubuntu), with a CI matrix and cross-platform skill installer.

### Documentation

- User and developer guides covering installation, configuration, architecture, Pull and verification, skills, troubleshooting, security, and contribution.

[Unreleased]: https://github.com/justbyteadmin/dsh-vibe-board/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/justbyteadmin/dsh-vibe-board/releases/tag/v0.1.1
[0.1.0]: https://github.com/justbyteadmin/dsh-vibe-board/releases/tag/v0.1.0
