# Screenshots

These are real captures of the DeepSeek Harness **Ticketboard** plugin UI, taken from an isolated demo DSH instance backed by a disposable, path-redacted copy of this repository's own DSHVIBEB board. They are page-only captures: no operating-system chrome, notifications, other sessions, usernames, hostnames, or real filesystem paths appear. The sidebar shows only generic DSH entries (see [Demo data](#demo-data)).

## Images

### Ticket board

[![Ticket board overview](./ticket-board.png)](./ticket-board.png)

*ticket-board.png* — 1570&times;534 PNG, ~67 KB. The Ticket board for the **dsh-vibe-board** project (**Project** dropdown set to `DSHVIBEB — dsh-vibe-board`) with **Show completed sprints** checked and the completed **Cross-Platform Migration** sprint visible. The left sidebar shows only generic entries (*New Session*, *Plugins*, *Ticket board*, *Automation tasks*, *More*, *Default workspace*); the main pane shows the **New project**, **Rename project**, and **Delete project** buttons, the sprint toolbar, the status filter chips (All 4, Backlog 0, Ready 0, In progress 0, In review 0, Done 4), and the four tickets DSHVIBEB-1&hellip;DSHVIBEB-4 marked **Done** and claimed by `DSH`.

ALT text: "Ticketboard UI with the Project dropdown set to DSHVIBEB — dsh-vibe-board, New project and Rename project buttons, Show completed sprints checked, All 4 and Done 4 chips, and four completed DSHVIBEB tickets under the Cross-Platform Migration sprint."

### Ticket detail

[![Ticket detail with DSHVIBEB-1 expanded](./ticket-detail.png)](./ticket-detail.png)

*ticket-detail.png* — 1570&times;991 PNG, ~120 KB. The same board with **DSHVIBEB-1** expanded, showing its **Done** status, **Release** and **Copy ticket spec** buttons, the disabled **Pull ticket** button, its three completed tasks, and the ticket's invariants table (Files, Context, Precheck, Contracts, Verify, Guard).

ALT text: "Ticketboard UI with ticket DSHVIBEB-1 expanded, showing its Done status, Release and Copy ticket spec buttons, three completed tasks, and the ticket invariants table (Files, Context, Precheck, Contracts, Verify, Guard)."

> **Note:** An *obsidian-board.png* (the Obsidian Bases view) is intentionally **not** included. It is an optional asset and was not captured cleanly using only the demo vault, so it was omitted rather than fabricated.

## Demo data

The capture instance used a disposable copy of this repository's own DSHVIBEB board; no live DSH profile or live vault was linked to it. Machine-specific user paths in task evidence were replaced with `C:/Users/example/...` placeholders before capture, and the vault copy itself is never committed.

- **Project:** dsh-vibe-board (key `DSHVIBEB`); the vault has no repository path set for this project.
- **Sprint:** Cross-Platform Migration — completed, ordered first. *Show completed sprints* is checked so its done tickets are visible.
- **Tickets** (all Done and claimed by `DSH`):
  - **DSHVIBEB-1** *Add cross-platform skill installer* — 3/3 tasks.
  - **DSHVIBEB-2** *Make runtime state paths and workspace matching portable* — 5/5 tasks.
  - **DSHVIBEB-3** *Add three-OS CI matrix and verify Node baseline* — 5/5 tasks.
  - **DSHVIBEB-4** *De-PowerShell docs and run final cross-platform verification* — 5/5 tasks.
- **Ticket detail:** DSHVIBEB-1 expanded, with its three completed tasks and the Files, Context, Precheck, Contracts, Verify, and Guard invariant rows.
- **Claimant:** `DSH` is the agent actor recorded on the repository's own board; no human username appears.

## Privacy notes

- Captures are **page-only**: the browser window, OS title bar, taskbar, notifications, and any other application or session are excluded. The sidebar is limited to generic DSH entries.
- The vault-path footer (which would render the demo vault location) and the onboarding dialog were hidden/dismissed before capture.
- The disposable vault copy's machine-specific user paths were replaced with placeholders before capture, and the copy stayed under the OS temp directory. The capture instance pointed only at that copy, never at the live vault or live profile.
- Each final PNG was reviewed **visually** and bytes were scanned for embedded metadata and personal data. The PNGs contain no text chunks (`tEXt`/`iTXt`/`zTXt`) or EXIF/profile metadata, and no real filesystem paths, hostnames, usernames, email addresses, or tokens appear.
- Files are 8-bit RGB PNGs, optimized losslessly, each well under 1 MB.

## Regeneration

The capture tooling lives outside this repository, in a `vibeboard-public-demo` folder under the OS temp directory, and is not committed. To regenerate:

1. **Prepare a disposable vault.** Copy the repository's own DSHVIBEB vault into `vibeboard-public-demo/vault-dshvibeb` under the OS temp directory, replace machine-specific user paths (for example `C:/Users/<name>/...`) with `C:/Users/example/...` placeholders, and keep it away from the live vault and live DSH profile. An equivalent demo vault can be seeded with the repository's built engine/store (`packages/dsh-plugin/engine.js` on top of `@vibeboard/vault-store`).
2. **Launch an isolated DSH instance.** Start DSH with a throwaway profile/home and the built plugin configured to point only at the disposable vault copy (never the live vault or live profile).
3. **Capture page-only.** Using a headless Chromium/Edge over CDP, open the Ticket board, check **Show completed sprints**, hide the vault-path footer, expand DSHVIBEB-1 for the detail shot, and capture the page at 1x and 2x.
4. **Crop, review, optimize.** Crop to the UI (removing empty margins and any chrome), review each image visually, scan bytes/metadata for forbidden strings, and save optimized 8-bit PNGs into `docs/assets/screenshots/`.

The capture scripts are referenced by description only; they remain in the temp directory and are never added to the repo.
