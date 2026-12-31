// install-skills.test.mjs - node:test coverage for scripts/install-skills.mjs.
// Every test writes only into temporary directories; the real user skills
// directory is snapshotted to prove the fallback never touches it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, "..");
const scriptPath = join(scriptsDir, "install-skills.mjs");
const skillNames = ["grill-me", "handoff"];
const realHome = homedir();
const realSkillsRoot = join(realHome, ".dsh", "skills");

function makeTempDir(t, label) {
  const dir = mkdtempSync(join(tmpdir(), "vibeboard-install-skills-" + label + "-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setEnv(env, name, value) {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === name.toLowerCase()) delete env[key];
  }
  if (value !== undefined) env[name] = value;
}

function createEnv(options) {
  const env = { ...process.env };
  setEnv(env, "DSH_HOME", options.dshHome);
  if (options.home !== undefined) {
    setEnv(env, "HOME", options.home);
    setEnv(env, "USERPROFILE", options.home);
    if (process.platform === "win32") {
      const parsed = parse(options.home);
      setEnv(env, "HOMEDRIVE", parsed.root.replace(/[\\/]+$/, ""));
      setEnv(env, "HOMEPATH", options.home.slice(parsed.root.length));
    }
  }
  return env;
}

function runInstaller(options) {
  const result = spawnSync(process.execPath, [options.script], {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.error, undefined, "installer spawn failed: " + String(result.error));
  return result;
}

function snapshotTree(root) {
  if (!existsSync(root)) return null;
  const entries = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (entry.isDirectory()) {
        entries.push([rel, "dir"]);
        walk(full);
      } else if (entry.isSymbolicLink()) {
        entries.push([rel, "link", readlinkSync(full)]);
      } else if (entry.isFile()) {
        const stats = statSync(full);
        const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
        entries.push([rel, "file", stats.size, stats.mtimeMs, hash]);
      }
    }
  };
  walk(root);
  return entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

function expectedSkill(name) {
  return readFileSync(join(repoRoot, "skills", name, "SKILL.md"), "utf8");
}

test("copies both skill folders into a temporary DSH_HOME and prints each destination", (t) => {
  const root = makeTempDir(t, "copy");
  const dshHome = join(root, "dsh-home");
  const cwd = join(root, "outside-repo");
  mkdirSync(cwd, { recursive: true });

  const result = runInstaller({ script: scriptPath, cwd, env: createEnv({ dshHome }) });

  assert.equal(result.status, 0, "installer failed: " + result.stderr);
  const destRoot = join(dshHome, "skills");
  for (const name of skillNames) {
    const destination = join(destRoot, name, "SKILL.md");
    assert.ok(existsSync(destination), "missing copied skill: " + destination);
    assert.equal(readFileSync(destination, "utf8"), expectedSkill(name));
  }
  const printed = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  assert.deepEqual(
    printed,
    skillNames.map((name) => join(destRoot, name)),
    "stdout should print exactly the copied destination paths",
  );
});

test("re-running the installer is idempotent and force-replaces destination files", (t) => {
  const root = makeTempDir(t, "idempotent");
  const dshHome = join(root, "dsh-home");
  const env = createEnv({ dshHome });

  const first = runInstaller({ script: scriptPath, cwd: root, env });
  assert.equal(first.status, 0, "first installer run failed: " + first.stderr);

  const destRoot = join(dshHome, "skills");
  writeFileSync(join(destRoot, "grill-me", "SKILL.md"), "stale content from an older install\n");

  const second = runInstaller({ script: scriptPath, cwd: root, env });
  assert.equal(second.status, 0, "second installer run failed: " + second.stderr);
  assert.equal(second.stdout, first.stdout, "re-run should copy to the same destinations");
  for (const name of skillNames) {
    const destination = join(destRoot, name, "SKILL.md");
    assert.ok(existsSync(destination), "missing copied skill after re-run: " + destination);
    assert.equal(
      readFileSync(destination, "utf8"),
      expectedSkill(name),
      "re-run should restore the source content for " + name,
    );
  }
});

test("missing DSH_HOME falls back to a temporary home without writing the real home", (t) => {
  const root = makeTempDir(t, "fallback");
  const fakeHome = join(root, "home");
  mkdirSync(fakeHome, { recursive: true });
  const before = snapshotTree(realSkillsRoot);

  const result = runInstaller({
    script: scriptPath,
    cwd: root,
    env: createEnv({ dshHome: undefined, home: fakeHome }),
  });

  assert.equal(result.status, 0, "installer failed: " + result.stderr);
  const destRoot = join(fakeHome, ".dsh", "skills");
  for (const name of skillNames) {
    const destination = join(destRoot, name, "SKILL.md");
    assert.ok(existsSync(destination), "fallback did not copy: " + destination);
    assert.equal(readFileSync(destination, "utf8"), expectedSkill(name));
  }
  assert.deepEqual(
    snapshotTree(realSkillsRoot),
    before,
    "installer must not write to the real user skills directory",
  );
});

test("trims DSH_HOME and treats a whitespace-only value as unset", (t) => {
  const root = makeTempDir(t, "trim");
  const fakeHome = join(root, "fake-home");
  const trimmedHome = join(root, "trimmed-dsh-home");
  mkdirSync(fakeHome, { recursive: true });

  const padded = runInstaller({
    script: scriptPath,
    cwd: root,
    env: createEnv({ dshHome: "  " + trimmedHome + "  ", home: fakeHome }),
  });
  assert.equal(padded.status, 0, "installer failed for a padded DSH_HOME: " + padded.stderr);
  for (const name of skillNames) {
    assert.ok(
      existsSync(join(trimmedHome, "skills", name, "SKILL.md")),
      "padded DSH_HOME should resolve through its trimmed value for " + name,
    );
  }
  assert.equal(
    existsSync(join(fakeHome, ".dsh")),
    false,
    "a non-empty DSH_HOME should take precedence over the home fallback",
  );

  const blank = runInstaller({
    script: scriptPath,
    cwd: root,
    env: createEnv({ dshHome: "   ", home: fakeHome }),
  });
  assert.equal(blank.status, 0, "installer failed for a blank DSH_HOME: " + blank.stderr);
  for (const name of skillNames) {
    assert.ok(
      existsSync(join(fakeHome, ".dsh", "skills", name, "SKILL.md")),
      "a whitespace-only DSH_HOME should fall back to <home>/.dsh/skills for " + name,
    );
  }
});

test("a missing source skill folder exits nonzero with a clear message before copying", (t) => {
  const root = makeTempDir(t, "missing");
  const fakeRepo = join(root, "fake-repo");
  const fakeScripts = join(fakeRepo, "scripts");
  const fakeSkills = join(fakeRepo, "skills");
  mkdirSync(fakeScripts, { recursive: true });
  mkdirSync(join(fakeSkills, "grill-me"), { recursive: true });
  cpSync(scriptPath, join(fakeScripts, "install-skills.mjs"));
  cpSync(
    join(repoRoot, "skills", "grill-me", "SKILL.md"),
    join(fakeSkills, "grill-me", "SKILL.md"),
  );
  const dshHome = join(root, "dsh-home");

  const result = runInstaller({
    script: join(fakeScripts, "install-skills.mjs"),
    cwd: root,
    env: createEnv({ dshHome }),
  });

  assert.equal(result.status, 1, "a missing source skill folder must exit 1");
  assert.match(result.stderr, /missing source skill folder/i);
  assert.match(result.stderr, /handoff/);
  assert.equal(
    existsSync(join(dshHome, "skills", "grill-me")),
    false,
    "nothing should be copied when a source skill folder is missing",
  );
});
