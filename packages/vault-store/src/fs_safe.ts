import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const WRITE_RETRY_DELAYS_MS: readonly number[] = [15, 40, 100, 250, 500];
export const STALE_LOCK_MS = 30_000;

const RETRYABLE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const CONFLICT_COPY_RE = / \(\d+\)\.md$/i;

export type VaultFsErrorCode =
  | 'LOCK_TIMEOUT'
  | 'VAULT_UNREADABLE'
  | 'VAULT_NOT_WRITABLE'
  | 'WRITE_FAILED';

export class VaultFsError extends Error {
  constructor(
    message: string,
    readonly code: VaultFsErrorCode,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'VaultFsError';
  }
}

export interface LockPayload {
  pid: number;
  acquiredAt: number;
  token: string;
}

export interface LockOptions {
  /**
   * Directory holding lock files. Defaults to %LOCALAPPDATA%\\vibeboard\\locks
   * on Windows when LOCALAPPDATA is set, and <home>/.vibeboard/locks everywhere
   * else (including Windows without LOCALAPPDATA). Never resolves to a temp dir.
   */
  stateDir?: string;
  /** How long to wait for an existing lock before giving up. */
  timeoutMs?: number;
  /** Age after which a lock file is considered stale. */
  staleMs?: number;
  /** Backoff floor between acquisition attempts. */
  retryDelayMs?: number;
}

export interface VaultHealth {
  ok: boolean;
  vaultPath: string;
  exists: boolean;
  readable: boolean;
  writable: boolean;
  isStreamDrive: boolean;
  conflictCount: number;
  conflicts: string[];
  warnings: string[];
  errors: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Normalizes a vault path for stable hashing across Windows casing and trailing
 * separators.
 */
export function normalizeVaultPath(vaultPath: string): string {
  const resolved = path.resolve(vaultPath);
  const normalized = resolved.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function hashVaultPath(vaultPath: string): string {
  return createHash('sha256').update(normalizeVaultPath(vaultPath)).digest('hex');
}

/**
 * Resolves the external state directory that must live OUTSIDE the vault
 * (Google Drive would otherwise sync lockfiles and backups).
 *
 * The base is %LOCALAPPDATA%/vibeboard on Windows when LOCALAPPDATA is a
 * non-empty string, and <home>/.vibeboard everywhere else (including Windows
 * without LOCALAPPDATA). It never resolves under os.tmpdir(). `env`,
 * `platform`, and `home` are injectable for testing; `sub` appends a state
 * subdir such as 'locks' or 'backups', and an empty `sub` returns the base.
 */
export function defaultStateDir(
  sub = 'locks',
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  home: string = os.homedir(),
): string {
  const localAppData = platform === 'win32' ? env.LOCALAPPDATA : undefined;
  const base = localAppData && localAppData.trim().length > 0
    ? path.join(localAppData, 'vibeboard')
    : path.join(home, '.vibeboard');
  return sub === '' ? base : path.join(base, sub);
}

export function lockFilePath(vaultPath: string, options: LockOptions = {}): string {
  const dir = options.stateDir ?? defaultStateDir('locks');
  return path.join(dir, `${hashVaultPath(vaultPath)}.lock`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists but belongs to another user.
    return code === 'EPERM';
  }
}

async function readLockPayload(lockPath: string): Promise<LockPayload | null> {
  try {
    const raw = await fs.readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (typeof parsed.pid !== 'number' || typeof parsed.acquiredAt !== 'number') {
      return null;
    }
    return {
      pid: parsed.pid,
      acquiredAt: parsed.acquiredAt,
      token: typeof parsed.token === 'string' ? parsed.token : '',
    };
  } catch {
    return null;
  }
}

/**
 * Returns true when an existing lockfile should be considered abandoned.
 */
export function isLockStale(payload: LockPayload | null, now = Date.now(), staleMs = STALE_LOCK_MS): boolean {
  if (!payload) return true;
  if (now - payload.acquiredAt > staleMs) return true;
  return !isProcessAlive(payload.pid);
}

export interface AcquiredLock {
  lockPath: string;
  release: () => Promise<void>;
}

async function acquireLockUnsafe(vaultPath: string, options: LockOptions): Promise<AcquiredLock> {
  const lockPath = lockFilePath(vaultPath, options);
  const staleMs = options.staleMs ?? STALE_LOCK_MS;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retryDelayMs = options.retryDelayMs ?? 10;
  const deadline = Date.now() + timeoutMs;
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  let attempt = 0;
  for (;;) {
    try {
      const handle = await fs.open(lockPath, 'wx');
      const payload: LockPayload = { pid: process.pid, acquiredAt: Date.now(), token };
      await handle.writeFile(JSON.stringify(payload), 'utf8');
      await handle.close();
      return {
        lockPath,
        release: async () => {
          const current = await readLockPayload(lockPath);
          if (current && current.token && current.token !== token) return;
          await fs.rm(lockPath, { force: true });
        },
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw new VaultFsError(`Failed to create lockfile ${lockPath}: ${String(code)}`, 'LOCK_TIMEOUT', err);
      }

      const payload = await readLockPayload(lockPath);
      let stale = isLockStale(payload, Date.now(), staleMs);
      if (payload === null) {
        // The holder may have created the lockfile but not flushed its payload
        // yet. Never steal a brand-new lockfile: only treat an unreadable lock
        // as abandoned once it has been sitting there for a moment.
        const stat = await fs.stat(lockPath).catch(() => null);
        if (stat !== null && Date.now() - stat.mtimeMs < 1_000) stale = false;
      }
      if (stale) {
        await fs.rm(lockPath, { force: true });
        continue;
      }

      if (Date.now() >= deadline) {
        throw new VaultFsError(
          `Timed out waiting for vault lock after ${timeoutMs}ms (held by pid ${payload?.pid ?? 'unknown'})`,
          'LOCK_TIMEOUT',
        );
      }

      attempt += 1;
      await sleep(Math.min(retryDelayMs * attempt, 250));
    }
  }
}

/**
 * Acquires an exclusive cross-process lock for a vault path. The lockfile lives
 * in the external state directory, never inside the Google Drive synced vault.
 */
export async function acquireVaultLock(
  vaultPath: string,
  options: LockOptions = {},
): Promise<AcquiredLock> {
  return acquireLockUnsafe(vaultPath, options);
}

/**
 * Runs `fn` while holding the vault lock, always releasing it afterwards.
 */
export async function withVaultLock<T>(
  vaultPath: string,
  options: LockOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const lock = await acquireVaultLock(vaultPath, options);
  try {
    return await fn();
  } finally {
    await lock.release().catch(() => undefined);
  }
}

function isRetryableFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return typeof code === 'string' && RETRYABLE_CODES.has(code);
}

/**
 * Writes a file directly (no temp file inside the vault) and retries transient
 * Windows sharing violations such as Google Drive's EBUSY/EPERM.
 */
export async function writeFileDirectWithRetry(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.writeFile(filePath, content, { encoding: 'utf8' });
      return;
    } catch (err) {
      const delay = WRITE_RETRY_DELAYS_MS[attempt];
      if (!isRetryableFsError(err) || delay === undefined) {
        throw new VaultFsError(
          `Failed to write ${filePath}: ${(err as NodeJS.ErrnoException)?.code ?? String(err)}`,
          'WRITE_FAILED',
          err,
        );
      }
      await sleep(delay);
    }
  }
}

/**
 * Reads a file with the same transient-error retry policy as writes.
 */
export async function readFileWithRetry(filePath: string): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fs.readFile(filePath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        throw new VaultFsError(`File not found: ${filePath}`, 'VAULT_UNREADABLE', err);
      }
      const delay = WRITE_RETRY_DELAYS_MS[attempt];
      if (!isRetryableFsError(err) || delay === undefined) {
        throw new VaultFsError(`Failed to read ${filePath}: ${code ?? String(err)}`, 'VAULT_UNREADABLE', err);
      }
      await sleep(delay);
    }
  }
}

/**
 * Path of the external backup directory for a vault (never inside the vault).
 */
export function backupDirForVault(vaultPath: string, stateDirOverride?: string): string {
  const dir = stateDirOverride ?? defaultStateDir('backups');
  return path.join(dir, hashVaultPath(vaultPath));
}

/**
 * Copies an existing Markdown file into the external backup store before it is
 * overwritten. Returns null when the target does not exist yet.
 */
export async function backupFileBeforeWrite(
  vaultPath: string,
  filePath: string,
  stateDirOverride?: string,
): Promise<string | null> {
  const relative = path.relative(path.resolve(vaultPath), path.resolve(filePath));
  const isInsideVault = relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
  const scope = isInsideVault ? relative : path.basename(filePath);

  const raw = await (async (): Promise<string | null> => {
    try {
      return await readFileWithRetry(filePath);
    } catch (err) {
      if (err instanceof VaultFsError && err.code === 'VAULT_UNREADABLE') return null;
      throw err;
    }
  })();

  if (raw === null) return null;

  const dir = backupDirForVault(vaultPath, stateDirOverride);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = scope.replace(/[\\/]+/g, '__');
  const backupPath = path.join(dir, `${safeName}.${stamp}.bak`);

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(backupPath, raw, 'utf8');
  return backupPath;
}

/**
 * Lists Google Drive conflict copies (`VB-12 (1).md`) as vault-relative paths.
 * These files are ignored by the indexer but surfaced to the user.
 */
export async function findConflictFiles(vaultPath: string): Promise<string[]> {
  const root = path.resolve(vaultPath);
  const conflicts: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.') {
        // Skip Obsidian internals such as .obsidian and .trash.
        if (entry.name.startsWith('.')) continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile() && CONFLICT_COPY_RE.test(entry.name)) {
        conflicts.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  }

  await walk(root);
  conflicts.sort();
  return conflicts;
}

/**
 * Returns true when a filename is a Google Drive conflict copy that must be
 * ignored when indexing vault notes.
 */
export function isConflictCopyName(name: string): boolean {
  return CONFLICT_COPY_RE.test(name);
}

/**
 * Non-destructive vault health probe. Never creates files inside the vault.
 */
export async function checkVaultHealth(vaultPath: string): Promise<VaultHealth> {
  const root = path.resolve(vaultPath);
  const warnings: string[] = [];
  const errors: string[] = [];

  let exists = false;
  let readable = false;
  let writable = false;

  try {
    const stat = await fs.stat(root);
    exists = stat.isDirectory();
    if (!exists) errors.push(`Vault path is not a directory: ${root}`);
  } catch {
    errors.push(`Vault path does not exist: ${root}`);
  }

  if (exists) {
    try {
      await fs.readdir(root);
      readable = true;
    } catch (err) {
      errors.push(`Vault is not readable: ${(err as NodeJS.ErrnoException)?.code ?? String(err)}`);
    }

    try {
      await fs.access(root, 0o777);
      writable = true;
    } catch {
      // Fall back to checking that our own vault metadata can be stat'd; no temp
      // files are created inside the Google Drive synced folder.
      try {
        const probe = path.join(root, '_vibeboard', '_vault.json');
        await fs.access(probe, 0o666);
        writable = true;
      } catch {
        warnings.push('Vault directory access bits could not be verified; writes will be attempted optimistically.');
      }
    }
  }

  const drive = path.parse(root).root.replace(/\\/g, '').replace(':', '').toUpperCase();
  const isStreamDrive = drive === 'G';
  if (isStreamDrive) {
    warnings.push(
      'Vault appears to live on a Google Drive stream mount (G:); expect occasional EBUSY/EPERM write retries.',
    );
  }

  let conflicts: string[] = [];
  if (exists && readable) {
    conflicts = await findConflictFiles(root);
    if (conflicts.length > 0) {
      warnings.push(
        `${conflicts.length} Google Drive conflict copy file(s) detected and ignored by the indexer.`,
      );
    }
  }

  return {
    ok: exists && readable && errors.length === 0,
    vaultPath: root,
    exists,
    readable,
    writable,
    isStreamDrive,
    conflictCount: conflicts.length,
    conflicts,
    warnings,
    errors,
  };
}
