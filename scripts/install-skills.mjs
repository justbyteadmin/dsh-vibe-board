#!/usr/bin/env node
//
// install-skills.mjs - cross-platform skill installer for dsh-vibe-board.
//
// Copies the bundled skill folders (skills/grill-me and skills/handoff)
// into the DSH skills directory used by the current user:
//   - <trimmed DSH_HOME>/skills when the DSH_HOME environment variable is
//     set to a non-empty value
//   - <os.homedir()>/.dsh/skills otherwise
//
// Node-only by design: no shell, no child_process, no platform-specific
// APIs. Copying is recursive and idempotent (fs.cpSync force: true).

import { cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_NAMES = ["grill-me", "handoff"];

// Locate the skills/ folder of the repo relative to this script
// (import.meta.url plus fileURLToPath) so the installer works from any
// working directory, on any OS.
const scriptDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = join(scriptDir, "..", "skills");

function resolveDestinationRoot() {
  const raw = process.env.DSH_HOME?.trim();
  if (raw) {
    return join(raw, "skills");
  }
  return join(homedir(), ".dsh", "skills");
}

const destinationRoot = resolveDestinationRoot();

// Check every source before copying anything: a missing skill folder fails
// fast with a clear message and a nonzero exit, leaving the destination
// untouched.
const missing = SKILL_NAMES.filter((name) => !existsSync(join(sourceRoot, name)));
if (missing.length > 0) {
  console.error(
    `install-skills: missing source skill folder(s) under ${sourceRoot}: ${missing.join(", ")}`,
  );
  // Set the exit code and exit naturally instead of calling process.exit(1):
  // stderr writes to a pipe are asynchronous, and process.exit() can truncate
  // the message before the invoking shell (PowerShell, cmd, bash, zsh) has
  // captured it. The exit code stays 1 either way.
  process.exitCode = 1;
} else {
  for (const name of SKILL_NAMES) {
    const source = join(sourceRoot, name);
    const destination = join(destinationRoot, name);
    try {
      cpSync(source, destination, { recursive: true, force: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`install-skills: failed to copy skill "${name}": ${reason}`);
      process.exitCode = 1;
      break;
    }
    console.log(destination);
  }
}
