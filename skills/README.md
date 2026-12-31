# Workflow Skills

Two bundled skills that drive the planning workflow around the Ticketboard plugin:

- **`/grill-me`** (`skills/grill-me/`) — interviews you in focused rounds to lock every design, UX, auth, and edge-case decision before coding, then closes with a compact Decision Summary.
- **`/handoff`** (`skills/handoff/`) — turns the settled decisions into right-sized, token-budgeted sprint tickets and writes them to the board, or to Markdown when no board tool is present.

Both are workflow dependencies, not plugin requirements: the plugin loads and its `vibeboard_*` tools work without them. `docs/skills.md` covers the skills in depth.

## Install

From a clone of this repository, run the bundled installer (Node/npm only — no shell-specific syntax):

```sh
npm run install:skills
```

It copies both skill folders (`grill-me` and `handoff`) into your DSH skills directory:

- `<DSH home>/skills` when a non-empty `DSH_HOME` environment variable is set,
- otherwise `<home>/.dsh/skills`.

The install is idempotent — re-running overwrites the previous copies — and only touches the skills directory.

Confirm both skills landed with this cross-platform Node check (the same command works on Windows, macOS, and Linux; it uses `DSH_HOME` when set, otherwise `~/.dsh/skills`):

```sh
node --input-type=module -e "import { existsSync } from 'node:fs'; import { homedir } from 'node:os'; import { join } from 'node:path'; const raw = process.env.DSH_HOME?.trim(); const root = raw ? join(raw, 'skills') : join(homedir(), '.dsh', 'skills'); const missing = ['grill-me', 'handoff'].filter((n) => !existsSync(join(root, n, 'SKILL.md'))); if (missing.length !== 0) { console.error('missing SKILL.md for: ' + missing.join(', ')); process.exit(1); } console.log('both SKILL.md files present under ' + root)"
```

It prints the directory it checked and exits nonzero if either `SKILL.md` is missing.

## Check in a new session

DSH loads skills at session start, so an already-running session will not see the new skills. After installing:

1. Start a **new** DSH session (a fresh session, not a continuation of the current one).
2. Confirm both skills are offered: type `/` in the composer and look for `/grill-me` and `/handoff`, or ask the new session to list its available skills and check that `grill-me` and `handoff` appear.

If either is missing, re-run `npm run install:skills` and start another new session.

## Flow: /grill-me then /handoff

1. **Lock decisions with `/grill-me`.** The agent asks 3–5 high-leverage questions per round, always offering a recommended default, until no ambiguous branch remains. It closes with a **Decision Summary** (`Locked Decisions`, `Edge Cases`, `Open Risks`).
2. **Turn the summary into tickets with `/handoff`.** Feed the Decision Summary to the handoff skill: it splits the work into tickets sized to a fixed context budget (150k ceiling) and produces a sprint overview with an invariant header.
3. **Where the tickets land.** With the Ticketboard plugin loaded, the handoff skill writes through the `vibeboard_*` tools (`vibeboard_import`) and returns the ticket keys table. Without board tools it falls back to emitting the tickets as a single Markdown block. The board vault is configurable: plugin settings, then `VIBEBOARD_VAULT_PATH`, then `<home>/Vibeboard-DSH`.

The plugin and the skills are independent: the skills drive the planning workflow, the plugin provides the board.
