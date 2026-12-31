import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { Ticket, TicketLog } from '@vibeboard/shared';
import { backupDirForVault, backupFileBeforeWrite, isConflictCopyName, writeFileDirectWithRetry } from './fs_safe.js';
import {
  ATTACHMENTS_DIR,
  PROJECT_NOTE_FILENAME,
  SPRINTS_DIR,
  TICKETS_DIR,
  parseProjectNote,
  parseSprintNote,
  parseTicketNote,
  ticketNoteFilename,
  type CustomSection,
  type ProjectNoteData,
  type SprintNoteData,
} from './markdown.js';

export interface TicketEntry {
  ticket: Ticket;
  logs: TicketLog[];
  customSections: CustomSection[];
  /** Monotonic per-ticket task counter so deleted task keys are never reused. */
  nextTaskNumber?: number;
}

export interface ProjectHandle {
  dir: string;
  state: ProjectNoteData;
}

export interface ProjectBundle {
  dir: string;
  state: ProjectNoteData;
  sprints: SprintNoteData[];
  tickets: TicketEntry[];
}

export function projectNotePath(projectDir: string): string {
  return path.join(projectDir, PROJECT_NOTE_FILENAME);
}

export function ticketsDir(projectDir: string): string {
  return path.join(projectDir, TICKETS_DIR);
}

export function sprintsDir(projectDir: string): string {
  return path.join(projectDir, SPRINTS_DIR);
}

export function attachmentsDir(projectDir: string): string {
  return path.join(projectDir, ATTACHMENTS_DIR);
}

export function ticketNotePath(projectDir: string, ticketKey: string): string {
  return path.join(ticketsDir(projectDir), ticketNoteFilename(ticketKey));
}

export function sprintNotePath(projectDir: string, sprintId: string): string {
  return path.join(sprintsDir(projectDir), sprintId + '.md');
}

async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function readProjectState(projectDir: string): Promise<ProjectNoteData | null> {
  const raw = await readTextOrNull(projectNotePath(projectDir));
  if (raw === null) return null;
  return parseProjectNote(raw);
}

async function listMarkdownFiles(dir: string): Promise<string[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw err;
  }

  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    if (isConflictCopyName(entry.name)) continue;
    files.push(entry.name);
  }
  files.sort();
  return files;
}

export async function readSprintNotes(projectDir: string): Promise<SprintNoteData[]> {
  const dir = sprintsDir(projectDir);
  const files = await listMarkdownFiles(dir);
  const sprints: SprintNoteData[] = [];
  for (const file of files) {
    const raw = await readTextOrNull(path.join(dir, file));
    if (raw === null) continue;
    const parsed = parseSprintNote(raw);
    if (parsed) sprints.push(parsed);
  }
  sprints.sort((a, b) =>
    a.orderIndex === b.orderIndex ? a.createdAt.localeCompare(b.createdAt) : a.orderIndex - b.orderIndex,
  );
  return sprints;
}

export async function readTicketEntries(projectDir: string): Promise<TicketEntry[]> {
  const dir = ticketsDir(projectDir);
  const files = await listMarkdownFiles(dir);
  const entries: TicketEntry[] = [];
  for (const file of files) {
    const raw = await readTextOrNull(path.join(dir, file));
    if (raw === null) continue;
    const parsed = parseTicketNote(raw);
    if (!parsed) continue;
    entries.push({
      ticket: parsed.ticket,
      logs: parsed.logs,
      customSections: parsed.customSections,
      ...(parsed.nextTaskNumber !== undefined ? { nextTaskNumber: parsed.nextTaskNumber } : {}),
    });
  }
  entries.sort((a, b) =>
    a.ticket.position === b.ticket.position
      ? a.ticket.createdAt.localeCompare(b.ticket.createdAt)
      : a.ticket.position - b.ticket.position,
  );
  return entries;
}

export async function readProjectBundle(projectDir: string): Promise<ProjectBundle> {
  const state = await readProjectState(projectDir);
  if (!state) {
    throw new Error('Missing or invalid project note: ' + projectNotePath(projectDir));
  }
  const [sprints, tickets] = await Promise.all([
    readSprintNotes(projectDir),
    readTicketEntries(projectDir),
  ]);
  return { dir: projectDir, state, sprints, tickets };
}

/**
 * Discovers project folders in the vault by locating `_project.md` notes. Scans
 * at most two levels deep so large Obsidian vaults stay cheap to index.
 */
export async function listProjectHandles(vaultPath: string): Promise<ProjectHandle[]> {
  const root = path.resolve(vaultPath);
  const handles: ProjectHandle[] = [];
  const seen = new Set<string>();

  const consider = async (dir: string): Promise<void> => {
    const key = dir.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const state = await readProjectState(dir);
    if (state) handles.push({ dir, state });
  };

  await consider(root);

  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    entries = [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    const child = path.join(root, entry.name);
    await consider(child);

    let grandChildren: import('node:fs').Dirent[] = [];
    try {
      grandChildren = await fs.readdir(child, { withFileTypes: true });
    } catch {
      grandChildren = [];
    }
    for (const grand of grandChildren) {
      if (!grand.isDirectory() || grand.name.startsWith('.')) continue;
      await consider(path.join(child, grand.name));
    }
  }

  handles.sort((a, b) => a.state.createdAt.localeCompare(b.state.createdAt));
  return handles;
}

/**
 * Writes a vault note directly (never via a `.tmp` file inside the vault) after
 * copying the previous revision into the external backup store.
 */
export async function writeVaultNote(
  vaultPath: string,
  backupsDir: string,
  filePath: string,
  content: string,
): Promise<void> {
  await backupFileBeforeWrite(vaultPath, filePath, backupsDir);
  await writeFileDirectWithRetry(filePath, content);
}

export async function removeVaultFile(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true });
}

/**
 * Deletes a vault note after copying the revision being removed into the
 * external backup store, so destructive operations stay recoverable.
 */
export async function removeVaultNote(
  vaultPath: string,
  backupsDir: string,
  filePath: string,
): Promise<void> {
  await backupFileBeforeWrite(vaultPath, filePath, backupsDir);
  await fs.rm(filePath, { force: true });
}

async function backupVaultFileForRemoval(
  vaultPath: string,
  backupsDir: string,
  filePath: string,
): Promise<string | null> {
  const root = path.resolve(vaultPath);
  const relative = path.relative(root, path.resolve(filePath));
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
  const dir = backupDirForVault(vaultPath, backupsDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = relative.replace(/[\\/]+/g, '__');
  const backupPath = path.join(dir, `${safeName}.${stamp}.bak`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(backupPath, bytes);
  return backupPath;
}

/**
 * Deletes a project directory after backing up every file outside the vault.
 * Refuses the vault root itself so a malformed project handle can never wipe
 * unrelated vault content. Binary attachments are copied byte-for-byte.
 */
export async function removeVaultTree(
  vaultPath: string,
  backupsDir: string,
  targetDir: string,
): Promise<number> {
  const root = path.resolve(vaultPath);
  const target = path.resolve(targetDir);
  const relative = path.relative(root, target);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Refusing to remove a directory outside or at the vault root: ' + target);
  }

  let removedFiles = 0;
  async function backupTree(dir: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await backupTree(full);
      } else if (entry.isFile()) {
        await backupVaultFileForRemoval(vaultPath, backupsDir, full);
        removedFiles += 1;
      }
    }
  }

  await backupTree(target);
  await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return removedFiles;
}
