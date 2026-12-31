import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  VaultFsError,
  acquireVaultLock,
  backupFileBeforeWrite,
  checkVaultHealth,
  defaultStateDir,
  findConflictFiles,
  isConflictCopyName,
  isLockStale,
  lockFilePath,
  withVaultLock,
  writeFileDirectWithRetry,
} from '../src/fs_safe.js';

let tmpRoot: string;
let vaultPath: string;
let stateDir: string;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-fs-test-'));
  vaultPath = path.join(tmpRoot, 'vault');
  stateDir = path.join(tmpRoot, 'state');
  await fs.mkdir(vaultPath, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

async function listAllFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  }
  await walk(dir);
  return out.sort();
}

describe('external lockfiles', () => {
  it('creates lockfiles outside the vault directory', async () => {
    const lock = await acquireVaultLock(vaultPath, { stateDir });
    const expected = lockFilePath(vaultPath, { stateDir });
    expect(lock.lockPath).toBe(expected);
    expect(lock.lockPath.startsWith(path.resolve(stateDir))).toBe(true);
    expect(lock.lockPath.startsWith(path.resolve(vaultPath))).toBe(false);

    const payload = JSON.parse(await fs.readFile(lock.lockPath, 'utf8'));
    expect(payload.pid).toBe(process.pid);
    expect(typeof payload.acquiredAt).toBe('number');

    expect(await listAllFiles(vaultPath)).toEqual([]);

    await lock.release();
    await expect(fs.access(lock.lockPath)).rejects.toBeTruthy();
  });

  it('serializes concurrent critical sections', async () => {
    const events: string[] = [];
    const task = (label: string) =>
      withVaultLock(vaultPath, { stateDir, timeoutMs: 5000 }, async () => {
        events.push('enter:' + label);
        await new Promise((resolve) => setTimeout(resolve, 25));
        events.push('exit:' + label);
      });

    await Promise.all([task('a'), task('b')]);

    const firstPair = events.slice(0, 2);
    const secondPair = events.slice(2, 4);
    for (const pair of [firstPair, secondPair]) {
      const [first, second] = pair;
      expect(first!.startsWith('enter:')).toBe(true);
      expect(second!.startsWith('exit:')).toBe(true);
      expect(first!.split(':')[1]).toBe(second!.split(':')[1]);
    }
  });

  it('recovers a stale lockfile whose pid is dead and timestamp is old', async () => {
    const lockPath = lockFilePath(vaultPath, { stateDir });
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    const stalePayload = { pid: 999999, acquiredAt: Date.now() - 60000, token: 'stale-token' };
    await fs.writeFile(lockPath, JSON.stringify(stalePayload), 'utf8');

    expect(isLockStale(stalePayload, Date.now(), 30000)).toBe(true);

    const lock = await acquireVaultLock(vaultPath, { stateDir, timeoutMs: 2000 });
    const payload = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    expect(payload.pid).toBe(process.pid);
    await lock.release();
  });

  it('times out rather than stealing a fresh, live lock', async () => {
    const lockPath = lockFilePath(vaultPath, { stateDir });
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }), 'utf8');

    await expect(
      acquireVaultLock(vaultPath, { stateDir, timeoutMs: 60, retryDelayMs: 5 }),
    ).rejects.toBeInstanceOf(VaultFsError);

    await fs.rm(lockPath, { force: true });
  });
});

describe('no temp files in the vault', () => {
  it('writes directly without creating .tmp or .bak siblings', async () => {
    const filePath = path.join(vaultPath, 'Tickets', 'VB-12.md');
    await writeFileDirectWithRetry(filePath, '# VB-12\n');

    const files = await listAllFiles(vaultPath);
    expect(files).toEqual(['Tickets/VB-12.md']);
    expect(files.some((f) => f.endsWith('.tmp') || f.endsWith('.bak'))).toBe(false);
  });

  it('places pre-write backups in the external backup dir', async () => {
    const filePath = path.join(vaultPath, 'Tickets', 'VB-12.md');
    await writeFileDirectWithRetry(filePath, 'original');

    const backupPath = await backupFileBeforeWrite(vaultPath, filePath, path.join(stateDir, 'backups'));
    expect(backupPath).not.toBeNull();
    expect(path.resolve(backupPath!).startsWith(path.resolve(stateDir))).toBe(true);
    expect(path.resolve(backupPath!).startsWith(path.resolve(vaultPath))).toBe(false);
    expect(await fs.readFile(backupPath!, 'utf8')).toBe('original');

    expect(await listAllFiles(vaultPath)).toEqual(['Tickets/VB-12.md']);
  });

  it('returns null when backing up a file that does not exist yet', async () => {
    const filePath = path.join(vaultPath, 'Tickets', 'missing.md');
    const backupPath = await backupFileBeforeWrite(vaultPath, filePath, path.join(stateDir, 'backups'));
    expect(backupPath).toBeNull();
  });
});

describe('Google Drive conflict copies', () => {
  it('detects conflict copy names', () => {
    expect(isConflictCopyName('VB-12 (1).md')).toBe(true);
    expect(isConflictCopyName('VB-12 (2).MD')).toBe(true);
    expect(isConflictCopyName('VB-12.md')).toBe(false);
    expect(isConflictCopyName('Notes (draft).md')).toBe(false);
  });

  it('lists conflict copies as vault-relative paths and ignores dotfolders', async () => {
    await fs.mkdir(path.join(vaultPath, 'Tickets'), { recursive: true });
    await fs.writeFile(path.join(vaultPath, 'Tickets', 'VB-12.md'), '# ok');
    await fs.writeFile(path.join(vaultPath, 'Tickets', 'VB-12 (1).md'), '# dupe');
    await fs.mkdir(path.join(vaultPath, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(vaultPath, '.obsidian', 'ignored (1).md'), 'x');

    const conflicts = await findConflictFiles(vaultPath);
    expect(conflicts).toEqual(['Tickets/VB-12 (1).md']);
  });
});

describe('vault health probe', () => {
  it('reports a healthy empty vault without creating junk files', async () => {
    const health = await checkVaultHealth(vaultPath);
    expect(health.ok).toBe(true);
    expect(health.exists).toBe(true);
    expect(health.readable).toBe(true);
    expect(health.conflictCount).toBe(0);
    expect(await listAllFiles(vaultPath)).toEqual([]);
  });

  it('reports a missing vault path', async () => {
    const health = await checkVaultHealth(path.join(tmpRoot, 'nope'));
    expect(health.ok).toBe(false);
    expect(health.exists).toBe(false);
    expect(health.errors.length).toBeGreaterThan(0);
  });

  it('reports conflict copies in the health warning list', async () => {
    await fs.writeFile(path.join(vaultPath, 'Ticket (1).md'), '# dupe');
    const health = await checkVaultHealth(vaultPath);
    expect(health.conflictCount).toBe(1);
    expect(health.conflicts).toEqual(['Ticket (1).md']);
    expect(health.warnings.some((w) => w.includes('conflict'))).toBe(true);
  });
});

describe('defaultStateDir', () => {
  const localAppData = 'C:\\Users\\tester\\AppData\\Local';
  const windowsHome = 'C:\\Users\\tester';

  it('uses %LOCALAPPDATA%/vibeboard on win32 when LOCALAPPDATA is set', () => {
    const env = { LOCALAPPDATA: localAppData };
    expect(defaultStateDir('locks', env, 'win32', windowsHome)).toBe(path.join(localAppData, 'vibeboard', 'locks'));
    expect(defaultStateDir('backups', env, 'win32', windowsHome)).toBe(path.join(localAppData, 'vibeboard', 'backups'));
    expect(defaultStateDir('', env, 'win32', windowsHome)).toBe(path.join(localAppData, 'vibeboard'));
    // The home directory must not be consulted while LOCALAPPDATA is present.
    expect(defaultStateDir('locks', env, 'win32', windowsHome)).not.toContain('.vibeboard');
  });

  it('falls back to <home>/.vibeboard on win32 when LOCALAPPDATA is unset, empty, or blank', () => {
    const expected = path.join(windowsHome, '.vibeboard', 'locks');
    expect(defaultStateDir('locks', {}, 'win32', windowsHome)).toBe(expected);
    expect(defaultStateDir('locks', { LOCALAPPDATA: '' }, 'win32', windowsHome)).toBe(expected);
    expect(defaultStateDir('locks', { LOCALAPPDATA: '   ' }, 'win32', windowsHome)).toBe(expected);
    expect(defaultStateDir('', { LOCALAPPDATA: '' }, 'win32', windowsHome)).toBe(path.join(windowsHome, '.vibeboard'));
  });

  it('uses <home>/.vibeboard on POSIX and ignores LOCALAPPDATA', () => {
    const home = '/home/tester';
    const expected = path.join(home, '.vibeboard', 'locks');
    for (const platform of ['linux', 'darwin']) {
      expect(defaultStateDir('locks', {}, platform, home)).toBe(expected);
      expect(defaultStateDir('locks', { LOCALAPPDATA: localAppData }, platform, home)).toBe(expected);
      expect(defaultStateDir('backups', {}, platform, home)).toBe(path.join(home, '.vibeboard', 'backups'));
    }
  });

  it('defaults the subdir to locks', () => {
    expect(defaultStateDir(undefined, {}, 'linux', '/home/tester')).toBe(path.join('/home/tester', '.vibeboard', 'locks'));
    expect(defaultStateDir(undefined, { LOCALAPPDATA: localAppData }, 'win32', windowsHome)).toBe(path.join(localAppData, 'vibeboard', 'locks'));
  });

  it('never resolves the default state dir under os.tmpdir()', () => {
    const tmp = path.resolve(os.tmpdir());
    const isUnderTmp = (target: string): boolean => {
      const resolved = path.resolve(target);
      return resolved === tmp || resolved.startsWith(tmp + path.sep);
    };
    for (const platform of ['linux', 'darwin']) {
      expect(isUnderTmp(defaultStateDir('locks', {}, platform, os.homedir()))).toBe(false);
      expect(isUnderTmp(defaultStateDir('backups', {}, platform, os.homedir()))).toBe(false);
    }
    // The win32 fallback (and the LOCALAPPDATA base) must not land in the temp dir either.
    expect(isUnderTmp(defaultStateDir('locks', {}, 'win32', path.resolve(path.sep, 'vb-fake-home')))).toBe(false);
    expect(isUnderTmp(defaultStateDir('locks', { LOCALAPPDATA: localAppData }, 'win32', windowsHome))).toBe(false);
  });

  it('lets an explicit stateDir win over the default state dir', () => {
    const lockPath = lockFilePath(vaultPath, { stateDir });
    expect(path.resolve(lockPath).startsWith(path.resolve(stateDir))).toBe(true);
    expect(path.resolve(lockPath).startsWith(path.resolve(defaultStateDir('locks')))).toBe(false);
  });
});
