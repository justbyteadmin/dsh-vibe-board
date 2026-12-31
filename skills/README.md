# Workflow Skills

Two bundled skills that drive the planning workflow around the Ticketboard plugin:

- **`/grill-me`** (`skills/grill-me/`) — interviews you in focused rounds to lock every design, UX, auth, and edge-case decision before coding, then closes with a compact Decision Summary.
- **`/handoff`** (`skills/handoff/`) — turns the settled decisions into right-sized, token-budgeted sprint tickets and writes them to the board, or to Markdown when no board tool is present.

Both are workflow dependencies, not plugin requirements: the plugin loads and its `vibeboard_*` tools work without them. `docs/skills.md` covers the skills in depth.

## Install (PowerShell)

Copy each skill folder into your DSH skills directory (`%USERPROFILE%\.dsh\skills`). From a clone of this repository, in PowerShell:

```powershell
$repo = (Get-Location).Path
$skills = Join-Path $env:USERPROFILE ".dsh\skills"

New-Item -ItemType Directory -Force -Path $skills | Out-Null

foreach ($skill in "grill-me", "handoff") {
    New-Item -ItemType Directory -Force -Path (Join-Path $skills $skill) | Out-Null
    Copy-Item -Recurse -Force -Path (Join-Path $repo "skills\$skill\*") -Destination (Join-Path $skills $skill)
}
```

The commands are idempotent — re-running overwrites the previous copies — and only touch `%USERPROFILE%\.dsh\skills`. Confirm each folder landed:

```powershell
Get-ChildItem (Join-Path $env:USERPROFILE ".dsh\skills\grill-me"),
              (Join-Path $env:USERPROFILE ".dsh\skills\handoff")
```

Each should list a `SKILL.md`.

## Check in a new session

DSH loads skills at session start, so an already-running session will not see the new skills. After installing:

1. Start a **new** DSH session (a fresh session, not a continuation of the current one).
2. Confirm both skills are offered: type `/` in the composer and look for `/grill-me` and `/handoff`, or ask the new session to list its available skills and check that `grill-me` and `handoff` appear.

If either is missing, re-run the install block and start another new session.

## Flow: /grill-me then /handoff

1. **Lock decisions with `/grill-me`.** The agent asks 3–5 high-leverage questions per round, always offering a recommended default, until no ambiguous branch remains. It closes with a **Decision Summary** (`Locked Decisions`, `Edge Cases`, `Open Risks`).
2. **Turn the summary into tickets with `/handoff`.** Feed the Decision Summary to the handoff skill: it splits the work into tickets sized to a fixed context budget (150k ceiling) and produces a sprint overview with an invariant header.
3. **Where the tickets land.** With the Ticketboard plugin loaded, the handoff skill writes through the `vibeboard_*` tools (`vibeboard_import`) and returns the ticket keys table. Without board tools it falls back to emitting the tickets as a single Markdown block. The board vault is configurable: plugin settings, then `VIBEBOARD_VAULT_PATH`, then `<home>/Vibeboard-DSH`.

The plugin and the skills are independent: the skills drive the planning workflow, the plugin provides the board.
