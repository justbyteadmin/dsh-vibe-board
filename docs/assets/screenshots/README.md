# Screenshots

These are real captures of the DeepSeek Harness **Ticketboard** plugin UI, taken from an isolated demo DSH instance whose only data is a disposable fictional demo vault. They are page-only captures: no operating-system chrome, notifications, other sessions, usernames, hostnames, or real filesystem paths appear. All ticket, sprint, project, and workspace content shown is fictional (see [Demo data](#demo-data)).

## Images

### Ticket board

[![Ticket board overview](./ticket-board.png)](./ticket-board.png)

*ticket-board.png* — 1570&times;534 PNG, ~60 KB. The Ticket board with the **Atlas Notes** demo project (**Project** dropdown set to `AN — Atlas Notes`) and the **Launch Checklist** sprint. The left sidebar shows only generic entries (*New Session*, *Plugins*, *Ticket board*, *Automation tasks*, *More*, *Default workspace*); the main pane shows the **New project**, **Rename project**, and **Delete project** buttons, the sprint toolbar, the status filter chips (All 4, Backlog 0, Ready 3, In progress 1, In review 0, Done 0), and the four tickets AN-1&hellip;AN-4 with their statuses, the *Claimed: demo-agent* label on AN-1, and the *Blocked (1)* badge on AN-3.

ALT text: "Ticketboard UI with the Project dropdown set to AN — Atlas Notes, New project and Rename project buttons, and the four Atlas Notes demo tickets: AN-1 In progress and claimed by demo-agent, AN-2 Ready, AN-3 Blocked by AN-2, AN-4 Ready, under the Launch Checklist sprint."

### Ticket detail

[![Ticket detail with blocked ticket expanded](./ticket-detail.png)](./ticket-detail.png)

*ticket-detail.png* — 1570&times;870 PNG, ~80 KB. The same board (including the Project dropdown and project controls) with **AN-3** expanded, demonstrating the per-ticket controls (*Status*, *Claim*, *Copy ticket spec*, *Pull ticket*), the task list with a task marked *Blocked by AN-2*, the *BLOCKED BY* section, and the ticket's invariants table (Files, Contracts, Verify, Guard).

ALT text: "Ticketboard UI with ticket AN-3 expanded, showing its Status selector and Claim, Copy ticket spec, and Pull ticket buttons, a task blocked by AN-2, the BLOCKED BY AN-2 section, and the ticket invariants table."

> **Note:** An *obsidian-board.png* (the Obsidian Bases view) is intentionally **not** included. It is an optional asset and was not captured cleanly using only fictional demo data, so it was omitted rather than fabricated.

## Demo data

Every value in the screenshots comes from a disposable demo vault seeded with fictional data. Nothing here is real:

- **Project:** Atlas Notes (key `AN`), bound to the fake workspace `C:/demo/atlas-notes`.
- **Sprint:** Launch Checklist — "Ship the fictional Atlas Notes public demo launch".
- **Tickets:**
  - **AN-1** *Seed demo content fixtures* — In progress, claimed by the fictional **demo-agent**, 1 of 2 tasks done.
  - **AN-2** *Write launch checklist copy* — Ready.
  - **AN-3** *Render ticket board screenshot* — Ready but **Blocked (1)** by AN-2.
  - **AN-4** *Verify demo vault seed script* — Ready.
- **Blocker:** AN-3 is blocked by AN-2 (the single blocked ticket / single blocker relationship shown).
- **Completed task with a 4-line handoff delta:** AN-1 task T1 is closed and carries a canonical delta (not expanded in the captures):
  - `Changed:` added `fixtures/atlas-launch.ts` with the fictional Atlas Notes launch checklist rows and wired them into the demo fixture loader
  - `Contracts:` `loadDemoChecklist()` returns readonly fixture rows keyed by AN ticket keys; no public plugin API or vault schema changed
  - `Verified:` `node packages/dsh-plugin/test/run.mjs` PASS (fictional demo commit)
  - `Next/Caveats:` fixture rows are fictional; replace them before any real sprint reuses this vault
- **Claimant:** `demo-agent` is a fictional actor name, not a real user.

## Privacy notes

- Captures are **page-only**: the browser window, OS title bar, taskbar, notifications, and any other application or session are excluded. The sidebar is limited to generic DSH entries.
- The vault-path footer (which would render the demo vault location) and the onboarding dialog were hidden/ dismissed before capture.
- The demo vault is seeded only with fictional data and was scanned to confirm it contains no personal paths, usernames, or emails.
- Each final PNG was reviewed **visually** and with **OCR/vision** (modlens), and its bytes were scanned for embedded metadata and real personal data. The PNGs contain no text chunks (`tEXt`/`iTXt`/`zTXt`) or EXIF/profile metadata, and no real filesystem paths, hostnames, usernames, email addresses, or tokens.
- Files are 8-bit RGB PNGs, optimized losslessly, each well under 1 MB.

## Regeneration

The capture tooling lives outside this repository, in a `vibeboard-public-demo` folder under the OS temp directory, and is not committed. To regenerate:

1. **Seed the demo vault.** Run the seeder script (description: `seed-demo-vault.mjs`), which uses the repo's built engine/store (`packages/dsh-plugin/engine.js` on top of `@vibeboard/vault-store`) to write the fictional Atlas Notes / Launch Checklist vault above into the `vibeboard-public-demo/vault` folder under the OS temp directory, pinned away from the live vault and live DSH profile.
2. **Launch an isolated DSH instance.** Start DSH with a throwaway profile/home and the built plugin configured to point only at the demo vault (never the live vault or live profile).
3. **Capture page-only.** Using a headless Chromium/Edge over CDP (script: `capture-shots.mjs`), open the Ticket board, hide the vault-path footer, expand AN-3 for the detail shot, and capture the page at 1x and 2x.
4. **Crop, review, optimize.** Crop to the UI (removing empty margins and any chrome), review each image visually and with OCR/vision, scan bytes/metadata for forbidden strings, and save optimized 8-bit PNGs into `docs/assets/screenshots/`.

The two scripts above are referenced by description only; they remain in the temp directory and are never added to the repo.
