import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  BOARD_OVERVIEW_BASE_FILENAME,
  listProjectHandles,
  renderProjectBoardBase,
  renderVaultOverviewBase,
  serializeProjectNote,
  serializeSprintNote,
  serializeTicketNote,
  slugifyProjectName,
  withVaultLock,
  writeFileDirectWithRetry,
} from '@vibeboard/vault-store';
import { BoardError } from './engine.js';

const ALLOWED_TYPES = ['feature', 'bug', 'chore', 'spike', 'refactor', 'docs'];
const ALLOWED_PRIORITIES = ['critical', 'high', 'medium', 'low'];
const ALLOWED_STATUSES = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];
const ALLOWED_SPRINT_STATUSES = ['planned', 'active', 'completed', 'archived'];
const ALLOWED_LOG_KINDS = ['status_change', 'claim', 'release', 'task_toggle', 'handoff_delta', 'comment', 'system'];

function txt(value) {
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value);
}

function arr(value) {
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').map((v) => String(v).trim());
  if (typeof value === 'string' && value.trim() !== '') return [value.trim()];
  return [];
}

function enumValue(raw, allowed, fallback) {
  const value = txt(raw).toLowerCase();
  return allowed.includes(value) ? value : fallback;
}

function addPrefix(prefix, raw, fallback) {
  const value = txt(raw) || fallback;
  return value.startsWith(prefix) ? value : prefix + value;
}

function splitFiles(raw) {
  if (Array.isArray(raw)) return raw.map((v) => txt(v)).filter(Boolean);
  const text = txt(raw);
  if (text === '') return [];
  const chunks = text.split(/\r?\n|,\s+/).map((item) => item.trim()).filter(Boolean);
  return chunks.length > 0 ? chunks : [text];
}

function splitContracts(raw) {
  if (Array.isArray(raw)) return raw.map((v) => txt(v)).filter(Boolean);
  const text = txt(raw);
  if (text === '') return [];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 ? lines : [text];
}

function shortTaskKey(ticketKey, taskKey) {
  const raw = txt(taskKey);
  const prefix = ticketKey + '.';
  if (raw.toUpperCase().startsWith(prefix.toUpperCase())) return raw.slice(prefix.length);
  const dot = raw.lastIndexOf('.');
  return dot >= 0 ? raw.slice(dot + 1) : raw;
}

function normalizeTaskRef(ticketKey, raw) {
  const value = txt(raw);
  if (value === '') return '';
  if (value.includes('.')) return value;
  if (/^T[1-9]\d*$/i.test(value)) return ticketKey + '.' + value.toUpperCase();
  return value;
}

function ticketNumber(key) {
  const match = /-(\d+)$/.exec(txt(key));
  return match ? Number(match[1]) || 0 : 0;
}

function taskNumber(taskKey) {
  const match = /\.T([1-9]\d*)$/.exec(txt(taskKey));
  return match ? Number(match[1]) || 0 : 0;
}

function normalizeLogKind(raw, message) {
  const kind = txt(raw).toLowerCase();
  if (ALLOWED_LOG_KINDS.includes(kind)) return kind;
  if (kind === 'note' || kind === 'comment') return 'comment';
  if (kind === 'update') {
    if (/\bclaimed\b/i.test(message)) return 'claim';
    if (/\breleased\b/i.test(message)) return 'release';
    if (/\bT\d+\s+(done|reopened)\b/i.test(message)) return 'task_toggle';
  }
  return 'system';
}

function makeLogId(raw, index) {
  const value = txt(raw);
  return addPrefix('log_', value, 'legacy_' + String(index));
}

async function inspectVaultEmptiness(vaultPath) {
  const handles = await listProjectHandles(vaultPath);
  if (handles.length > 0) return { empty: false, reason: 'The vault already contains a VibeBoard project.' };
  const unexpected = [];
  async function walk(dir, relative, depth) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (error) { if (error && error.code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const rel = relative === '' ? entry.name : relative + '/' + entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full, rel, depth + 1); continue; }
      if (relative === '' && entry.name === BOARD_OVERVIEW_BASE_FILENAME) continue;
      unexpected.push(rel);
    }
  }
  await walk(vaultPath, '', 0);
  if (unexpected.length > 0) return { empty: false, reason: 'The vault already contains files: ' + unexpected.slice(0, 5).join(', ') + (unexpected.length > 5 ? ' …' : '') };
  return { empty: true, reason: null };
}

async function readLegacyBoard(legacyBoardPath) {
  let raw;
  try { raw = await fs.readFile(legacyBoardPath, 'utf8'); }
  catch (error) { if (error && error.code === 'ENOENT') return { exists: false, state: null, error: null }; throw error; }
  try {
    const state = JSON.parse(raw);
    if (!state || typeof state !== 'object') return { exists: true, state: null, error: 'The legacy board file is not a JSON object.' };
    return { exists: true, state, error: null };
  } catch (error) { return { exists: true, state: null, error: String(error.message ?? error) }; }
}

async function previewInternal(engine) {
  const runtime = await engine.getRuntime();
  const legacy = await readLegacyBoard(engine.legacyBoardPath);
  const emptiness = await inspectVaultEmptiness(engine.vaultPath);
  const base = {
    sourceFile: engine.legacyBoardPath,
    vaultPath: engine.vaultPath,
    applied: Boolean(runtime.migration && runtime.migration.appliedAt),
    vaultEmpty: emptiness.empty,
    available: false,
    reason: null,
    counts: { projects: 0, sprints: 0, tickets: 0, tasks: 0, logs: 0, ticketLogs: 0, unattachedLogs: 0, pulls: 0 },
    migration: runtime.migration ?? null,
  };
  if (!legacy.exists) { base.reason = 'No legacy board.json was found at ' + engine.legacyBoardPath; return base; }
  if (legacy.error) { base.reason = 'Legacy board could not be read: ' + legacy.error; return base; }
  const state = legacy.state;
  const tickets = Array.isArray(state.tickets) ? state.tickets : [];
  const logs = Array.isArray(state.logs) ? state.logs : [];
  const ticketKeys = new Set(tickets.map((t) => txt(t.ticketKey).toLowerCase()));
  const ticketLogs = logs.filter((l) => ticketKeys.has(txt(l.ticketKey).toLowerCase())).length;
  base.counts = {
    projects: (Array.isArray(state.projects) ? state.projects : []).length,
    sprints: (Array.isArray(state.sprints) ? state.sprints : []).length,
    tickets: tickets.length,
    tasks: tickets.reduce((n, t) => n + (Array.isArray(t.tasks) ? t.tasks.length : 0), 0),
    logs: logs.length,
    ticketLogs,
    unattachedLogs: logs.length - ticketLogs,
    pulls: (Array.isArray(state.pulls) ? state.pulls : []).length,
  };
  if (!emptiness.empty) { base.reason = emptiness.reason; return base; }
  base.available = true;
  return base;
}

export async function previewMigration(engine) {
  return previewInternal(engine);
}

function buildNotes(oldState, engine) {
  const files = [];
  const createdAt = new Date().toISOString();
  const projects = Array.isArray(oldState.projects) ? oldState.projects.filter((p) => p && typeof p === 'object') : [];
  const oldSprints = Array.isArray(oldState.sprints) ? oldState.sprints.filter((s) => s && typeof s === 'object') : [];
  const oldTickets = Array.isArray(oldState.tickets) ? oldState.tickets.filter((t) => t && typeof t === 'object') : [];
  const oldLogs = Array.isArray(oldState.logs) ? oldState.logs.filter((l) => l && typeof l === 'object') : [];
  const oldPulls = Array.isArray(oldState.pulls) ? oldState.pulls.filter((p) => p && typeof p === 'object') : [];
  const projectIdMap = new Map();
  const sprintIdMap = new Map();
  const ticketIdMap = new Map();
  const ticketKeyToProject = new Map();
  const usedSlugs = new Set();
  const projectReports = [];

  files.push({ rel: BOARD_OVERVIEW_BASE_FILENAME, content: renderVaultOverviewBase() });

  for (const ticket of oldTickets) {
    const owner = txt(ticket.projectId);
    const key = txt(ticket.ticketKey).toLowerCase();
    if (owner !== '' && key !== '') ticketKeyToProject.set(key, owner);
  }

  for (const [projectIndex, oldProject] of projects.entries()) {
    const oldId = txt(oldProject.id) || 'legacy-project-' + projectIndex;
    const projectId = addPrefix('proj_', oldId, 'legacy-project-' + projectIndex);
    projectIdMap.set(oldId, projectId);
    const name = txt(oldProject.name) || txt(oldProject.key) || 'Imported project';
    const keyPrefix = (txt(oldProject.key) || derivePrefix(name) || 'VB').toUpperCase().slice(0, 16);
    let slug = slugifyProjectName(name);
    let suffix = 2;
    while (usedSlugs.has(slug)) { slug = slugifyProjectName(name) + '-' + String(suffix); suffix += 1; }
    usedSlugs.add(slug);
    const projectSprints = oldSprints.filter((s) => txt(s.projectId) === oldId);
    const projectTickets = oldTickets.filter((t) => txt(t.projectId) === oldId);
    const maxTicketNumber = projectTickets.reduce((max, ticket) => Math.max(max, ticketNumber(ticket.ticketKey)), 0);
    const updatedAt = txt(oldProject.updatedAt) || txt(oldProject.createdAt) || createdAt;
    const projectNote = {
      id: projectId, slug, name, keyPrefix,
      ...(txt(oldProject.description) !== '' ? { description: txt(oldProject.description) } : {}),
      ...(txt(oldProject.repoPath) !== '' ? { repoPath: txt(oldProject.repoPath) } : {}),
      nextTicketNumber: maxTicketNumber + 1,
      boardVersion: 0,
      createdAt: txt(oldProject.createdAt) || createdAt,
      updatedAt,
    };
    files.push({ rel: slug + '/_project.md', content: serializeProjectNote(projectNote) });
    files.push({ rel: slug + '/Board.base', content: renderProjectBoardBase(name) });
    files.push({ rel: slug + '/Attachments/.keep', content: '' });

    const sprintReports = [];
    for (const [sprintIndex, oldSprint] of projectSprints.entries()) {
      const oldSprintId = txt(oldSprint.id) || 'legacy-sprint-' + sprintIndex;
      const sprintId = addPrefix('sprint_', oldSprintId, 'legacy-sprint-' + sprintIndex);
      sprintIdMap.set(oldSprintId, sprintId);
      const status = enumValue(oldSprint.status, ALLOWED_SPRINT_STATUSES, 'planned');
      const sprintCreated = txt(oldSprint.createdAt) || createdAt;
      const sprintUpdated = txt(oldSprint.completedAt) || sprintCreated;
      const sprintNote = {
        id: sprintId, projectId, name: txt(oldSprint.name) || 'Sprint ' + String(sprintIndex + 1),
        ...(txt(oldSprint.goal) !== '' ? { goal: txt(oldSprint.goal) } : {}),
        status,
        orderIndex: Number.isFinite(Number(oldSprint.orderIndex)) ? Number(oldSprint.orderIndex) : sprintIndex,
        ...(status !== 'planned' ? { startedAt: sprintCreated } : {}),
        ...(oldSprint.completedAt ? { endedAt: txt(oldSprint.completedAt) } : status === 'completed' || status === 'archived' ? { endedAt: sprintUpdated } : {}),
        createdAt: sprintCreated, updatedAt: sprintUpdated,
      };
      files.push({ rel: slug + '/Sprints/' + sprintId + '.md', content: serializeSprintNote(sprintNote) });
      sprintReports.push({ id: sprintId, name: sprintNote.name, tickets: 0 });
    }

    const ticketReports = [];
    for (const [ticketIndex, oldTicket] of projectTickets.entries()) {
      const oldTicketId = txt(oldTicket.id) || 'legacy-ticket-' + ticketIndex;
      const ticketId = addPrefix('tkt_', oldTicketId, 'legacy-ticket-' + ticketIndex);
      ticketIdMap.set(oldTicketId, ticketId);
      const ticketKey = txt(oldTicket.ticketKey) || keyPrefix + '-' + String(ticketIndex + 1);
      const oldSprintId = txt(oldTicket.sprintId);
      const sprintId = oldSprintId !== '' ? sprintIdMap.get(oldSprintId) ?? null : null;
      const createdAtTicket = txt(oldTicket.createdAt) || createdAt;
      const updatedAtTicket = txt(oldTicket.updatedAt) || createdAtTicket;
      const oldTasks = Array.isArray(oldTicket.tasks) ? [...oldTicket.tasks].sort((a, b) => (Number(a.orderIndex) || 0) - (Number(b.orderIndex) || 0)) : [];
      let maxTask = 0;
      const tasks = oldTasks.map((oldTask, taskIndex) => {
        const suffix = shortTaskKey(ticketKey, txt(oldTask.taskKey) || 'T' + String(taskIndex + 1));
        const taskKey = ticketKey + '.' + suffix;
        maxTask = Math.max(maxTask, taskNumber(taskKey));
        const isDone = oldTask.isDone === true;
        return {
          id: ticketId + '_task_' + taskKey,
          ticketId, taskKey,
          orderIndex: Number.isFinite(Number(oldTask.orderIndex)) ? Number(oldTask.orderIndex) : taskIndex,
          title: txt(oldTask.title) || '(untitled task)',
          isDone,
          blockedBy: arr(oldTask.blockedBy).map((ref) => normalizeTaskRef(ticketKey, ref)),
          ...(txt(oldTask.verify) !== '' ? { verify: txt(oldTask.verify) } : {}),
          ...(txt(oldTask.handoffDelta) !== '' ? { handoffDelta: txt(oldTask.handoffDelta) } : {}),
          ...(isDone ? { completedAt: txt(oldTask.completedAt) || updatedAtTicket } : {}),
          createdAt: txt(oldTask.createdAt) || createdAtTicket,
          updatedAt: txt(oldTask.updatedAt) || updatedAtTicket,
        };
      });
      const ticket = {
        id: ticketId, projectId, sprintId, ticketKey,
        title: txt(oldTicket.title) || ticketKey,
        type: enumValue(oldTicket.type, ALLOWED_TYPES, 'feature'),
        priority: enumValue(oldTicket.priority, ALLOWED_PRIORITIES, 'medium'),
        status: enumValue(oldTicket.status, ALLOWED_STATUSES, 'backlog'),
        position: Number.isFinite(Number(oldTicket.position)) ? Number(oldTicket.position) : ticketIndex,
        claimedBy: txt(oldTicket.claimedBy) || null,
        source: 'import', sourceHarness: 'dsh',
        blockedBy: arr(oldTicket.blockedBy),
        externalBlockers: arr(oldTicket.externalBlockers),
        files: splitFiles(oldTicket.files),
        ...(txt(oldTicket.context) !== '' ? { context: txt(oldTicket.context) } : {}),
        contracts: splitContracts(oldTicket.contracts),
        ...(txt(oldTicket.precheck) !== '' ? { precheck: txt(oldTicket.precheck) } : {}),
        ...(txt(oldTicket.verify) !== '' ? { verify: txt(oldTicket.verify) } : {}),
        ...(txt(oldTicket.guard) !== '' ? { guard: txt(oldTicket.guard) } : {}),
        ...(txt(oldTicket.notes) !== '' ? { notes: txt(oldTicket.notes) } : {}),
        tasks, createdAt: createdAtTicket, updatedAt: updatedAtTicket,
      };
      const ticketLogs = oldLogs
        .filter((log) => txt(log.ticketKey).toLowerCase() === ticketKey.toLowerCase())
        .map((log, index) => {
          const message = txt(log.text);
          return {
            id: makeLogId(log.id, index),
            ticketId, ticketKey,
            actor: 'migrated',
            kind: normalizeLogKind(log.kind, message),
            message,
            createdAt: txt(log.at) || createdAtTicket,
          };
        })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const customSections = [];
      if (txt(oldTicket.context) !== '') customSections.push({ heading: 'Context', body: txt(oldTicket.context) });
      files.push({
        rel: slug + '/Tickets/' + ticketKey + '.md',
        content: serializeTicketNote(ticket, ticketLogs, { customSections, ...(maxTask > 0 ? { nextTaskNumber: maxTask + 1 } : {}) }),
      });
      ticketReports.push({ ticketKey, title: ticket.title, tasks: tasks.length, logs: ticketLogs.length });
      const report = sprintReports.find((s) => s.id === sprintId);
      if (report) report.tickets += 1;
    }

    const unattached = oldLogs.filter((log) => {
      const key = txt(log.ticketKey).toLowerCase();
      if (key === '') return projectIndex === 0;
      const owner = ticketKeyToProject.get(key);
      if (owner !== undefined) return false;
      return projectIndex === 0;
    });
    if (unattached.length > 0) {
      const lines = ['# Legacy activity log', '', '_Imported from the old Ticketboard board.json. These entries were not attached to a ticket._', ''];
      for (const log of unattached) lines.push('- ' + (txt(log.at) || '') + ' — `' + (txt(log.kind) || 'system') + '`: ' + (txt(log.text) || ''));
      files.push({ rel: slug + '/Legacy Activity Log.md', content: lines.join('\n') + '\n' });
    }
    projectReports.push({ id: projectId, slug, name, tickets: ticketReports, sprints: sprintReports });
  }

  const mappedPulls = oldPulls.map((pull, index) => ({
    ...pull,
    id: txt(pull.id) || 'legacy-pull-' + index,
    projectId: projectIdMap.get(txt(pull.projectId)) ?? txt(pull.projectId),
    sprintId: pull.sprintId ? sprintIdMap.get(txt(pull.sprintId)) ?? pull.sprintId : null,
    status: txt(pull.status) === 'active' ? 'cancelled' : txt(pull.status) || 'completed',
    ...(txt(pull.status) === 'active' ? { cancelledAt: createdAt, legacyActive: true, cancelReason: 'Migrated from the old plugin; sessions are not resumed across migration.' } : {}),
    migrated: true,
  }));
  return { files, projectReports, mappedPulls, projectIdMap, ticketKeyToProject };
}

async function writeFilesToStaging(files, stagingDir) {
  await fs.rm(stagingDir, { recursive: true, force: true });
  for (const file of files) {
    const full = path.join(stagingDir, ...file.rel.split('/'));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, file.content, 'utf8');
  }
}

async function copyTree(src, dst, { skipExistingRootOverview = false } = {}) {
  await fs.mkdir(dst, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) { await copyTree(from, to); continue; }
    if (entry.name === '.keep') { await fs.mkdir(path.dirname(to), { recursive: true }); continue; }
    if (skipExistingRootOverview && path.dirname(src) === path.dirname(src) && entry.name === BOARD_OVERVIEW_BASE_FILENAME) {
      try { await fs.access(to); continue; } catch { /* missing, copy it */ }
    }
    let content;
    try { content = await fs.readFile(from, 'utf8'); } catch (error) { if (error && error.code === 'ENOENT') continue; throw error; }
    let exists = false;
    try { await fs.access(to); exists = true; } catch { /* fresh */ }
    if (exists) throw new BoardError('CONFLICT', 'Refusing to overwrite existing vault file: ' + to);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await writeFileDirectWithRetry(to, content);
  }
}

export async function migrateLegacyBoard(engine) {
  return withVaultLock(engine.vaultPath, { stateDir: engine.store.locksDir }, async () => {
    const preview = await previewInternal(engine);
    if (!preview.available) throw new BoardError('MIGRATION_UNAVAILABLE', preview.reason || 'Migration is not available');
    const legacy = await readLegacyBoard(engine.legacyBoardPath);
    const built = buildNotes(legacy.state, engine);
    const archiveDir = path.join(engine.runtimeDir, 'archive');
    await fs.mkdir(archiveDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(archiveDir, 'legacy-board-' + stamp + '.json');
    await fs.copyFile(engine.legacyBoardPath, backupPath);
    const pullsPath = path.join(archiveDir, 'legacy-pulls-' + stamp + '.json');
    await fs.writeFile(pullsPath, JSON.stringify(built.mappedPulls, null, 2) + '\n', 'utf8');
    const stagingDir = path.join(engine.runtimeDir, 'migration-staging-' + process.pid + '-' + stamp);
    await writeFilesToStaging(built.files, stagingDir);
    try {
      await copyTree(stagingDir, engine.vaultPath, { skipExistingRootOverview: true });
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const appliedAt = new Date().toISOString();
    await engine.mutateRuntime((runtime) => {
      runtime.history.push(...built.mappedPulls);
      runtime.migration = { appliedAt, source: engine.legacyBoardPath, backupPath, pullsArchivePath: pullsPath, counts: preview.counts };
    });
    await engine._remember();
    return { migrated: true, vaultPath: engine.vaultPath, backupPath, pullsArchivePath: pullsPath, counts: preview.counts, projects: built.projectReports };
  });
}

function derivePrefix(raw) {
  const cleaned = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return cleaned.slice(0, 8);
}
