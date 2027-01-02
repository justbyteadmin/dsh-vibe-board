import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { ObsidianVaultStore, missingDefinitionOfReadyFields } from '@vibeboard/vault-store';
import { boardView, isSprintClosed, openSprintTasks, sprintView, ticketView, STATUSES } from './views.js';
import { computeFactoryMetrics, computeLegacyBaseline, pairLegacyArchiveFiles } from './metrics.js';

export class BoardError extends Error {
  constructor(code, message, details) {
    super(String(message ?? code));
    this.name = 'BoardError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function resolveDshHome(env = process.env) {
  const configured = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  return configured !== '' ? configured : path.join(homedir(), '.dsh');
}

export function defaultRuntimeDir(env = process.env) {
  return path.join(resolveDshHome(env), 'vibeboard-obsidian');
}

export function defaultLegacyBoardPath(env = process.env) {
  return path.join(resolveDshHome(env), 'vibeboard', 'board.json');
}

export function defaultVaultPath(env = process.env) {
  const configured = typeof env.VIBEBOARD_VAULT_PATH === 'string' ? env.VIBEBOARD_VAULT_PATH.trim() : '';
  return configured !== '' ? configured : path.join(homedir(), 'Vibeboard-DSH');
}

function titleCase(value) {
  const text = String(value ?? '');
  return text === '' ? text : text[0].toUpperCase() + text.slice(1);
}

function shortTaskKey(ticketKey, taskKey) {
  const raw = String(taskKey ?? '');
  const prefix = String(ticketKey) + '.';
  if (raw.toUpperCase().startsWith(prefix.toUpperCase())) return raw.slice(prefix.length);
  const dot = raw.lastIndexOf('.');
  return dot >= 0 ? raw.slice(dot + 1) : raw;
}

function fullTaskKey(ticketKey, taskKey) {
  const raw = String(taskKey ?? '').trim();
  if (raw === '') return raw;
  if (raw.toUpperCase().startsWith(String(ticketKey).toUpperCase() + '.')) return raw;
  if (/^T[1-9]\d*$/i.test(raw)) return ticketKey + '.' + raw.toUpperCase();
  if (/^[A-Za-z0-9_-]+\.T[1-9]\d*$/.test(raw)) return raw;
  return ticketKey + '.' + raw;
}

export function validateHandoffDelta(value) {
  const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  if (lines.length < 4) return false;
  const has = (label) => lines.some((line) => new RegExp('^' + label.replace('/', '\\/') + ':\\s*\\S', 'i').test(line));
  return has('Changed') && has('Contracts') && has('Verified') && (has('Next/Caveats') || has('Deviations'));
}

const DELTA_PLACEHOLDER_SET = new Set(['looks good', 'looks good to me', 'lgtm', 'ok', 'okay', 'fine', 'good', 'great', 'nice', 'all good', 'all set', 'same', 'done', 'complete', 'completed', 'works', 'working', 'pass', 'passes', 'tested', 'check', 'checked', 'verified', 'tbd', 'yes', 'no', 'yep', 'nope', 'nothing', 'n/a', 'na', 'none', 'null', 'empty', 'no changes', 'no change', 'not tested', 'untested', 'no verification']);
const DELTA_EMPTY_ANSWER_SET = new Set(['none', 'n/a', 'na', 'nothing', 'no changes', 'no change', 'no contracts', 'no contract changes', 'no caveats', 'no deviations']);

export function checkHandoffDeltaSubstance(value) {
  const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const contentOf = (label) => {
    const escaped = label.replace('/', '\\/');
    for (const line of lines) {
      const match = line.match(new RegExp('^' + escaped + ':\\s*(.*)$', 'i'));
      if (match !== null) return match[1].trim();
    }
    return null;
  };
  const normalize = (text) => text.toLowerCase().replace(/[.!]+$/, '').trim();
  const checks = [['Changed', true], ['Contracts', true], ['Verified', false]];
  for (const [label, allowEmptyAnswer] of checks) {
    const content = contentOf(label);
    if (content === null || content === '') {
      return { ok: false, reason: 'handoffDelta line "' + label + ':" is empty - state what changed, which contracts it touched, and how it was verified' };
    }
    const normalized = normalize(content);
    if (DELTA_PLACEHOLDER_SET.has(normalized) && !(allowEmptyAnswer && DELTA_EMPTY_ANSWER_SET.has(normalized))) {
      return { ok: false, reason: 'handoffDelta line "' + label + ':" is a placeholder ("' + content + '") - replace it with the actual ' + label.toLowerCase() + ' content' };
    }
  }
  return { ok: true };
}

function derivePrefix(raw, fallback = 'VB') {
  const cleaned = String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return cleaned === '' ? fallback : cleaned.slice(0, 8);
}

function renderTicketTable(rows) {
  const cell = (value) => String(value ?? '').replace(/\|/g, '/');
  const out = ['| Key | Title | Blocked by | Files |', '| --- | --- | --- | --- |'];
  for (const row of rows) {
    const blocked = row.blockedBy.length === 0 ? 'None' : row.blockedBy.join(', ');
    out.push('| ' + cell(row.ticketKey) + ' | ' + cell(row.title) + ' | ' + cell(blocked) + ' | ' + cell(row.files === '' ? '-' : row.files) + ' |');
  }
  return out.join('\n');
}

function blankRuntime() {
  return { version: 1, activeRun: null, history: [], migration: null };
}

function normalizeRuntime(raw) {
  const runtime = blankRuntime();
  if (raw === null || typeof raw !== 'object') return runtime;
  if (Array.isArray(raw.history)) runtime.history = raw.history.filter((row) => row && typeof row === 'object');
  if (raw.migration && typeof raw.migration === 'object') runtime.migration = raw.migration;
  if (raw.activeRun && typeof raw.activeRun === 'object' && ['active', 'paused'].includes(raw.activeRun.status)) runtime.activeRun = raw.activeRun;
  return runtime;
}

function toLegacyState(boards, runtime) {
  const projects = boards.map(({ project }) => ({
    id: project.id,
    key: project.keyPrefix,
    name: project.name,
    repoPath: project.repoPath ?? '',
    slug: project.slug,
    description: project.description ?? '',
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }));
  const sprints = [];
  const tickets = [];
  for (const board of boards) {
    for (const sprint of board.sprints) {
      sprints.push({
        id: sprint.id,
        projectId: sprint.projectId,
        name: sprint.name,
        goal: sprint.goal ?? '',
        status: sprint.status,
        orderIndex: sprint.orderIndex ?? 0,
        startedAt: sprint.startedAt,
        endedAt: sprint.endedAt,
        completedAt: sprint.endedAt ?? null,
        createdAt: sprint.createdAt,
        updatedAt: sprint.updatedAt,
      });
    }
    for (const ticket of board.tickets) {
      tickets.push({
        id: ticket.id,
        projectId: ticket.projectId,
        sprintId: ticket.sprintId ?? null,
        ticketKey: ticket.ticketKey,
        title: ticket.title,
        type: titleCase(ticket.type),
        priority: titleCase(ticket.priority),
        status: ticket.status,
        position: ticket.position ?? 0,
        claimedBy: ticket.claimedBy ?? null,
        source: ticket.source,
        sourceHarness: ticket.sourceHarness ?? null,
        blockedBy: [...(ticket.blockedBy ?? [])],
        externalBlockers: [...(ticket.externalBlockers ?? [])],
        files: (ticket.files ?? []).join(', '),
        context: ticket.context ?? '',
        precheck: ticket.precheck ?? '',
        contracts: (ticket.contracts ?? []).join('\n'),
        verify: ticket.verify ?? '',
        guard: ticket.guard ?? '',
        notes: ticket.notes ?? '',
        tasks: (ticket.tasks ?? []).map((task) => ({
          id: task.id,
          taskKey: shortTaskKey(ticket.ticketKey, task.taskKey),
          fullTaskKey: task.taskKey,
          title: task.title,
          isDone: task.isDone === true,
          orderIndex: task.orderIndex ?? 0,
          blockedBy: [...(task.blockedBy ?? [])],
          ...(task.verify !== undefined ? { verify: task.verify } : {}),
          handoffDelta: task.handoffDelta ?? '',
          completedAt: task.completedAt,
          // Verdict fields (TICKETBO-3.T3) surfaced for the Pull verify gate
          // (TICKETBO-4.T1) and T2's verdict routing; absent on tasks that
          // carry no verdict so the shape of unverified tasks is unchanged.
          ...(task.verifiedBy !== undefined ? { verifiedBy: task.verifiedBy } : {}),
          ...(task.verifyVerdict !== undefined ? { verifyVerdict: task.verifyVerdict } : {}),
          ...(task.verifyEvidence !== undefined ? { verifyEvidence: task.verifyEvidence } : {}),
        })),
        createdAt: ticket.createdAt,
        updatedAt: ticket.updatedAt,
      });
    }
  }
  const pulls = runtime.activeRun && (runtime.activeRun.status === 'active' || runtime.activeRun.status === 'paused') ? [runtime.activeRun] : [];
  return { version: 1, projects, sprints, tickets, pulls, logs: [] };
}

function structuralFingerprint(boards) {
  const payload = boards.map((board) => ({
    project: { id: board.project.id, slug: board.project.slug, name: board.project.name, keyPrefix: board.project.keyPrefix, repoPath: board.project.repoPath ?? '' },
    sprints: board.sprints.map((s) => ({ id: s.id, name: s.name, goal: s.goal ?? '', status: s.status, orderIndex: s.orderIndex, endedAt: s.endedAt ?? null })),
    tickets: board.tickets.map((t) => ({
      id: t.id, ticketKey: t.ticketKey, title: t.title, type: t.type, priority: t.priority, status: t.status, sprintId: t.sprintId ?? null, position: t.position,
      claimedBy: t.claimedBy ?? null, blockedBy: t.blockedBy, externalBlockers: t.externalBlockers, files: t.files, contracts: t.contracts,
      precheck: t.precheck ?? '', verify: t.verify ?? '', guard: t.guard ?? '', context: t.context ?? '', notes: t.notes ?? '',
      tasks: t.tasks.map((x) => ({ id: x.id, taskKey: x.taskKey, title: x.title, isDone: x.isDone, orderIndex: x.orderIndex, blockedBy: x.blockedBy, verify: x.verify ?? '', handoffDelta: x.handoffDelta ?? '' })),
    })),
    conflicts: board.conflicts ?? [],
  }));
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Scope a runtime object's pull records to one project (a fresh object; nothing is mutated).
 * @param {{ version: number, activeRun: object | null, history: object[], migration: object | null }} runtime
 * @param {string} projectId @returns {object} */
function scopeRuntimeToProject(runtime, projectId) {
  const activeRun = runtime.activeRun;
  return {
    version: runtime.version,
    activeRun: activeRun !== null && activeRun.projectId === projectId ? activeRun : null,
    history: runtime.history.filter((record) => record.projectId === projectId),
    migration: runtime.migration,
  };
}

/** Match a normalized legacy archive project against a current vault project by
 *  id, key prefix, name, or slug. Archive project ids carry the migration's
 *  proj_ prefix, so a project still present from the same migration also
 *  matches by id. */
function legacyProjectMatchesProject(legacyProject, project) {
  const legacyId = typeof legacyProject.id === 'string' ? legacyProject.id : '';
  const legacyKey = typeof legacyProject.keyPrefix === 'string' ? legacyProject.keyPrefix.toUpperCase() : '';
  const legacyName = typeof legacyProject.name === 'string' ? legacyProject.name.toLowerCase() : '';
  const legacySlug = typeof legacyProject.slug === 'string' ? legacyProject.slug.toLowerCase() : '';
  return (legacyId !== '' && legacyId === project.id)
    || (legacyKey !== '' && legacyKey === String(project.keyPrefix ?? '').toUpperCase())
    || (legacyName !== '' && legacyName === String(project.name ?? '').toLowerCase())
    || (legacySlug !== '' && legacySlug === String(project.slug ?? '').toLowerCase());
}

export class TicketboardEngine {
  constructor(options = {}) {
    const vaultPath = typeof options.vaultPath === 'string' && options.vaultPath.trim() !== '' ? options.vaultPath.trim() : defaultVaultPath(options.env);
    this.vaultPath = path.resolve(vaultPath);
    this.runtimeDir = path.resolve(options.runtimeDir || defaultRuntimeDir(options.env));
    this.runtimeFile = path.join(this.runtimeDir, 'runtime.json');
    this.legacyBoardPath = path.resolve(options.legacyBoardPath || defaultLegacyBoardPath(options.env));
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.store = new ObsidianVaultStore({ vaultPath: this.vaultPath, stateDir: this.runtimeDir });
    this._runtimeQueue = Promise.resolve();
    this._lastFingerprint = null;
    this._lastSnapshots = null;
  }

  // Always read runtime.json from disk. Several DSH windows/processes can
  // share one runtime directory, and a process that cached an older snapshot
  // missed Pulls started or finished by another window (for example a deleted
  // project whose Pull still occupied activeRun).
  async _loadRuntime() {
    try {
      const raw = JSON.parse(await fs.readFile(this.runtimeFile, 'utf8'));
      return normalizeRuntime(raw);
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        this.log('runtime file could not be read: ' + String(error.message ?? error));
        try { await fs.copyFile(this.runtimeFile, this.runtimeFile + '.corrupt-' + Date.now()); } catch { /* best effort */ }
      }
      return blankRuntime();
    }
  }

  async _saveRuntime(runtime) {
    await fs.mkdir(this.runtimeDir, { recursive: true });
    const temp = this.runtimeFile + '.' + process.pid + '.tmp';
    await fs.writeFile(temp, JSON.stringify(runtime, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, this.runtimeFile);
  }

  async getRuntime() {
    const runtime = await this._loadRuntime();
    return JSON.parse(JSON.stringify(runtime));
  }

  async mutateRuntime(change) {
    const run = this._runtimeQueue.then(async () => {
      const runtime = await this._loadRuntime();
      const result = await change(runtime);
      await this._saveRuntime(runtime);
      return result;
    });
    this._runtimeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async setActiveRun(run) {
    return this.mutateRuntime((runtime) => { runtime.activeRun = run; });
  }

  async updateActiveRun(patch) {
    return this.mutateRuntime((runtime) => {
      if (runtime.activeRun !== null) Object.assign(runtime.activeRun, patch);
      return runtime.activeRun === null ? null : JSON.parse(JSON.stringify(runtime.activeRun));
    });
  }

  async finishActiveRun(status, extra = {}) {
    return this.mutateRuntime((runtime) => {
      if (runtime.activeRun === null) return null;
      const finished = { ...runtime.activeRun, ...extra, status, updatedAt: new Date().toISOString() };
      runtime.history.push(finished);
      runtime.activeRun = null;
      return finished;
    });
  }

  async loadSnapshots() {
    const projects = await this.store.listProjects();
    const boards = [];
    for (const project of projects) {
      const board = await this.store.getBoard({ projectId: project.id, includeLogs: false });
      if ('unchanged' in board) continue;
      boards.push({ project: board.project, sprints: board.sprints, tickets: board.tickets, logs: board.logs, version: board.version, conflicts: board.conflicts ?? [] });
    }
    return boards;
  }

  async loadLegacyState() {
    const runtime = await this.getRuntime();
    const boards = await this.loadSnapshots();
    return { state: toLegacyState(boards, runtime), boards, runtime };
  }

  async _remember() {
    const boards = await this.loadSnapshots();
    this._lastSnapshots = boards;
    this._lastFingerprint = structuralFingerprint(boards);
    return boards;
  }

  async readBoardView(options = {}) {
    const { state } = await this.loadLegacyState();
    const view = boardView(state, options);
    view.file = this.vaultPath;
    view.vaultPath = this.vaultPath;
    view.runtimeDir = this.runtimeDir;
    return view;
  }

  async summary(options = {}) {
    const view = await this.readBoardView(options);
    return {
      file: view.file,
      projectKey: view.projectKey,
      projects: view.projects.map((project) => project.key + ' - ' + project.name + ' (' + String(project.ticketCount) + ' tickets)'),
      sprints: view.sprints.map((sprint) => ({ id: sprint.id, name: sprint.name, status: sprint.status, goal: sprint.goal, tickets: String(sprint.doneCount) + '/' + String(sprint.ticketCount) + ' done' })),
      pulls: view.pulls.map((pull) => ({
        id: pull.id, scope: pull.scope, ticketKey: pull.ticketKey, sprint: pull.sprintName,
        workspace: pull.workspace === null ? null : pull.workspace.path,
        model: pull.model === null ? null : pull.model.provider + '/' + pull.model.model,
        currentTask: pull.currentTask, waiting: pull.waiting, status: pull.status, error: pull.error ?? null,
      })),
      tickets: view.tickets.map((ticket) => ({
        ticketKey: ticket.ticketKey, title: ticket.title, status: ticket.status, sprint: ticket.sprintName, claimedBy: ticket.claimedBy,
        blocked: ticket.isBlocked ? ticket.unresolvedBlockers.join(', ') : null,
        blocks: ticket.blocks.length === 0 ? null : ticket.blocks.join(', '),
        tasks: String(ticket.doneCount) + '/' + String(ticket.taskCount),
      })),
      counts: view.counts,
    };
  }

  /**
   * Read-only factory metrics: the live board/runtime state plus a baseline
   * recomputed from the legacy migration archives in <runtimeDir>/archive.
   * Strictly read-only: this never writes the vault, runtime.json, or the
   * archives, and it leaves the eight existing tools untouched.
   *
   * options.project (optional) is a project ref matched like _resolveProject
   * (id, slug, key, or name). With a ref, BOTH the live metrics and the
   * baseline are scoped to that project (baseline pulls are matched through
   * the archived project ids); without one, every project is included. An
   * unknown ref throws BoardError('NOT_FOUND'), consistent with _resolveProject.
   *
   * Return shape (plain JSON-serializable object):
   * {
   *   overall, byProject, byType, pulls,   // live: computeFactoryMetrics over
     //   current boards loaded WITH logs (store.getBoard includeLogs:true, the
     //   BOARD_LOG_LIMIT window the existing tools see) and the pull runtime
   *   baseline: {
   *     overall, byProject, byType, pulls, // the same shape computed from every
     //   archive/legacy-board-*.json paired with its legacy-pulls-<stamp>.json
     //   (unpaired or unparsable pulls fall back to an empty list, malformed
     //   board files are skipped, and a missing/empty archive directory still
     //   yields an all-zero baseline - never undefined/NaN)
   *     archives: [{ boardFile, pullsFile }], // ingested source file names;
       //   pullsFile is null when the board file has no same-stamp pulls file
   *   }
   * }
   */
  async getMetrics(options = {}) {
    const settings = options !== null && typeof options === 'object' ? options : {};
    const ref = typeof settings.project === 'string' ? settings.project.trim() : '';
    const project = ref === '' ? null : await this._resolveProject(ref);
    const listed = await this.store.listProjects();
    const boards = [];
    for (const entry of listed) {
      const board = await this.store.getBoard({ projectId: entry.id, includeLogs: true });
      if ('unchanged' in board) continue;
      boards.push({ project: board.project, sprints: board.sprints, tickets: board.tickets, logs: board.logs, version: board.version, conflicts: board.conflicts ?? [] });
    }
    const runtime = await this.getRuntime();
    const live = computeFactoryMetrics(
      project === null ? boards : boards.filter((board) => board.project.id === project.id),
      project === null ? runtime : scopeRuntimeToProject(runtime, project.id),
    );
    const archiveInputs = await this._loadLegacyArchiveInputs();
    const baseline = computeLegacyBaseline(archiveInputs, project === null ? {} : { matchesProject: (legacyProject) => legacyProjectMatchesProject(legacyProject, project) });
    return { ...live, baseline: { ...baseline.metrics, archives: baseline.archives } };
  }

  /**
   * Read <runtimeDir>/archive for the legacy migration archives and return
   * raw parse inputs for computeLegacyBaseline: legacy-board-*.json files
   * paired with their same-stamp legacy-pulls-*.json (pulls null when
   * unpaired or unparsable). Strictly read-only: unreadable or malformed
   * files are skipped and a missing archive directory yields no inputs.
   */
  async _loadLegacyArchiveInputs() {
    const archiveDir = path.join(this.runtimeDir, 'archive');
    let names;
    try { names = await fs.readdir(archiveDir); } catch { return []; }
    const inputs = [];
    for (const pair of pairLegacyArchiveFiles(names)) {
      let board;
      try { board = JSON.parse(await fs.readFile(path.join(archiveDir, pair.boardFile), 'utf8')); }
      catch { continue; }
      let pulls = null;
      if (pair.pullsFile !== null) {
        try { pulls = JSON.parse(await fs.readFile(path.join(archiveDir, pair.pullsFile), 'utf8')); }
        catch { pulls = null; }
      }
      inputs.push({ boardFile: pair.boardFile, board, pullsFile: pair.pullsFile, pulls });
    }
    return inputs;
  }

  async _resolveProject(ref, { optional = true } = {}) {
    const projects = await this.store.listProjects();
    const wanted = typeof ref === 'string' ? ref.trim() : '';
    if (wanted === '') {
      if (!optional) throw new BoardError('VALIDATION_ERROR', 'project is required');
      if (projects.length === 1) return projects[0];
      if (projects.length === 0) throw new BoardError('NOT_FOUND', 'no project yet; import a handoff or create a project first');
      throw new BoardError('VALIDATION_ERROR', 'project is required when the vault has more than one project');
    }
    const upper = wanted.toUpperCase();
    const lower = wanted.toLowerCase();
    const found = projects.find((p) => p.id === wanted || p.slug.toLowerCase() === lower || p.keyPrefix.toUpperCase() === upper || p.name.toLowerCase() === lower);
    if (!found) throw new BoardError('NOT_FOUND', 'project ' + wanted + ' does not exist');
    return found;
  }

  async _ensureProjectForImport(settings = {}) {
    const ref = typeof settings.project === 'string' ? settings.project.trim() : '';
    const projects = await this.store.listProjects();
    const wanted = ref !== '' ? ref : (typeof settings.projectName === 'string' ? settings.projectName.trim() : '');
    if (wanted !== '') {
      const upper = wanted.toUpperCase();
      const lower = wanted.toLowerCase();
      const found = projects.find((p) => p.id === wanted || p.keyPrefix.toUpperCase() === upper || p.name.toLowerCase() === lower || p.slug === lower);
      if (found) return found;
    } else if (projects.length === 1) {
      return projects[0];
    } else if (projects.length > 1) {
      throw new BoardError('VALIDATION_ERROR', 'project is required when the vault has more than one project');
    }
    const name = (typeof settings.projectName === 'string' && settings.projectName.trim() !== '' ? settings.projectName.trim() : ref !== '' ? ref : 'Local board').slice(0, 80);
    const prefix = derivePrefix(ref || name, 'VB');
    await this.store.ensureInitialized();
    return this.store.createProject({ name, keyPrefix: prefix, ...(settings.repoPath ? { repoPath: String(settings.repoPath).trim().slice(0, 400) } : {}) });
  }

  async _findTicket(ticketKey) {
    const boards = await this.loadSnapshots();
    for (const board of boards) {
      const ticket = board.tickets.find((t) => t.ticketKey.toUpperCase() === String(ticketKey ?? '').trim().toUpperCase() || t.id === ticketKey);
      if (ticket) return { board, ticket };
    }
    throw new BoardError('NOT_FOUND', 'ticket ' + ticketKey + ' does not exist');
  }

  async importHandoff(args = {}, actor = 'agent') {
    await this.store.ensureInitialized();
    const project = await this._ensureProjectForImport(args);
    // The store applies the definition-of-ready gate (TICKETBO-2.T2): a ready
    // import - including the 'ready' default below - of a ticket without a
    // non-empty verify and at least one contract lands in backlog instead, with
    // a 'DoR gate: missing <fields>' system log on the ticket.
    const result = await this.store.importHandoff({
      projectId: project.id,
      markdown: typeof args.markdown === 'string' ? args.markdown : '',
      ...(args.targetStatus !== undefined ? { targetStatus: args.targetStatus } : { targetStatus: 'ready' }),
      upsert: true,
      ...(args.sprintName !== undefined ? { sprintName: args.sprintName } : {}),
      ...(args.sprintGoal !== undefined ? { sprintGoal: args.sprintGoal } : {}),
      ...(args.sprintId !== undefined ? { sprintId: args.sprintId } : {}),
      harness: typeof args.harness === 'string' && args.harness.trim() !== '' ? args.harness : 'dsh',
      source: 'mcp',
    }, actor);
    const rows = result.results.map((row) => ({
      action: row.action === 'created' ? 'created' : 'updated',
      ticketKey: row.ticket.ticketKey,
      title: row.ticket.title,
      taskCount: row.ticket.tasks.length,
      blockedBy: [...row.ticket.blockedBy],
      files: row.ticket.files.join(', '),
    }));
    await this._remember();
    return {
      projectId: result.projectId,
      projectKey: result.project.keyPrefix,
      sprintId: result.sprintId,
      sprintName: result.sprint ? result.sprint.name : '',
      count: rows.length,
      tickets: rows.map(({ files: _files, ...row }) => row),
      table: renderTicketTable(rows),
    };
  }

  async getSpec(args = {}) {
    const ticketKey = typeof args.ticketKey === 'string' ? args.ticketKey.trim() : '';
    if (ticketKey === '') throw new BoardError('VALIDATION_ERROR', 'ticketKey is required');
    const taskKey = args.taskKey === undefined || args.taskKey === '' ? undefined : fullTaskKey(ticketKey, args.taskKey);
    try {
      const result = await this.store.getTicketSpec({ ticketKey, ...(taskKey !== undefined ? { taskKey } : {}) });
      const meta = result.structuredContent;
      return {
        ...meta,
        text: result.prompt,
        prompt: result.prompt,
        unresolvedTaskBlockers: meta.unresolvedTaskBlockers ?? {},
      };
    } catch (error) {
      throw mapError(error);
    }
  }

  async updateTicket(payload = {}, options = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const human = options.human === true;
    const actor = options.actor ?? (human ? 'human' : 'agent');
    const enforceDelta = options.enforceDelta ?? !human;
    const ticketKeyInput = typeof settings.ticketKey === 'string' ? settings.ticketKey.trim() : '';
    if (ticketKeyInput === '') throw new BoardError('VALIDATION_ERROR', 'ticketKey is required');
    const loaded = await this._findTicket(ticketKeyInput);
    const ticketKey = loaded.ticket.ticketKey;
    const current = loaded.ticket;
    const forceOverride = settings.forceOverride === true;
    if (forceOverride) {
      const reason = typeof settings.forceOverrideReason === 'string' ? settings.forceOverrideReason.trim() : '';
      if (reason.length < 20) throw new BoardError('VALIDATION_ERROR', 'forceOverride requires forceOverrideReason: at least 20 characters naming who approved and why (e.g. "user confirmed in this session that the vault checkbox edit is intentional")');
      this.log('[forceOverride] actor=' + String(actor) + ' ticket=' + ticketKey + ' reason=' + reason.slice(0, 300));
    }
    let requestedStatus;
    if (settings.status !== undefined) {
      requestedStatus = typeof settings.status === 'string' ? settings.status.trim().toLowerCase() : '';
      if (!STATUSES.includes(requestedStatus)) throw new BoardError('INVALID_STATUS', 'Invalid status: ' + settings.status);
    }
    if (requestedStatus === 'ready' && current.status !== 'ready') {
      // Definition-of-ready gate: a ticket transitioning into ready must carry
      // a non-empty verify and at least one contract. Spike and docs tickets
      // are exempt. Throws before any write, for agent and human callers alike.
      // The missing-field logic is shared with the handoff import gate in
      // vault-store (missingDefinitionOfReadyFields) so both name the same fields.
      const missing = missingDefinitionOfReadyFields(current);
      if (missing.length > 0) {
        throw new BoardError('VALIDATION_ERROR', 'ticket ' + ticketKey + ' cannot move to ready: missing ' + missing.join(' and ') + ' (definition of ready requires a non-empty verify and at least one contract; spike and docs tickets are exempt)');
      }
    }
    const hasTaskChange = settings.isDone !== undefined || settings.handoffDelta !== undefined;
    let taskKey;
    if (hasTaskChange) {
      if (typeof settings.taskKey !== 'string' || settings.taskKey.trim() === '') throw new BoardError('VALIDATION_ERROR', 'taskKey is required when changing a task');
      taskKey = fullTaskKey(ticketKey, settings.taskKey);
    }
    const task = taskKey === undefined ? undefined : current.tasks.find((t) => t.taskKey.toUpperCase() === taskKey.toUpperCase() || t.id === settings.taskKey);
    if (taskKey !== undefined && !task) throw new BoardError('NOT_FOUND', 'task ' + settings.taskKey + ' is not on ' + ticketKey);
    const wantsDone = settings.isDone === true;
    const deltaProvided = typeof settings.handoffDelta === 'string' ? settings.handoffDelta.trim() : '';
    if (enforceDelta) {
      if (deltaProvided !== '' && !validateHandoffDelta(deltaProvided)) {
        throw new BoardError('VALIDATION_ERROR', 'handoffDelta must contain four lines: Changed, Contracts, Verified, and Next/Caveats (or Deviations)');
      }
      if (wantsDone && task && task.isDone !== true) {
        const candidate = deltaProvided !== '' ? deltaProvided : (task.handoffDelta ?? '');
        if (!validateHandoffDelta(candidate)) {
          throw new BoardError('VALIDATION_ERROR', 'handoffDelta must contain four lines: Changed, Contracts, Verified, and Next/Caveats (or Deviations)');
        }
        const substance = checkHandoffDeltaSubstance(candidate);
        if (!substance.ok) throw new BoardError('VALIDATION_ERROR', substance.reason);
        const repoPath = loaded.board !== null && typeof loaded.board === 'object' && typeof loaded.board.project === 'object' && loaded.board.project !== null && typeof loaded.board.project.repoPath === 'string' ? loaded.board.project.repoPath.trim() : '';
        if (repoPath !== '') {
          let hasGitDir = false;
          try { await fs.stat(path.join(repoPath, '.git')); hasGitDir = true; } catch { hasGitDir = false; }
          if (hasGitDir) {
            const verifiedMatch = candidate.match(/^Verified:\s*(.*)$/im);
            const verified = verifiedMatch === null ? '' : verifiedMatch[1].trim();
            if (!/\b[0-9a-f]{7,40}\b/.test(verified)) {
              throw new BoardError('VALIDATION_ERROR', 'the project repoPath (' + repoPath + ') is a git repository: the Verified line must cite the commit SHA (7-40 hex chars) of the committed work, e.g. "Verified: npm test PASS (commit 1a2b3c4)"');
            }
          }
        }
      }
    }
    if (requestedStatus === 'done') {
      const remaining = current.tasks.map((t) => ({ id: t.id, isDone: t.id === task?.id && settings.isDone !== undefined ? settings.isDone === true : t.isDone === true }));
      if (remaining.some((t) => !t.isDone)) throw new BoardError('VALIDATION_ERROR', 'ticket still has open tasks; close every task before marking it done');
    }
    let sprintId;
    let sprintChanged = false;
    if (settings.sprint !== undefined) {
      sprintChanged = true;
      if (settings.sprint === null || settings.sprint === '') sprintId = null;
      else {
        const wanted = String(settings.sprint).trim().toLowerCase();
        const sprint = loaded.board.sprints.find((s) => s.id === settings.sprint || s.name.toLowerCase() === wanted);
        if (!sprint) throw new BoardError('INVALID_SPRINT', 'sprint ' + String(settings.sprint) + ' is not in this project');
        sprintId = sprint.id;
      }
    }
    if (hasTaskChange && wantsDone && task && task.isDone === true && !settings.handoffDelta) {
      // Already done; no extra task write is needed unless a delta was supplied.
    }
    const cascades = { unblockedTickets: [], unblockedTasks: [], reblockedTickets: [], reblockedTasks: [] };
    const mergeCascade = (result) => {
      if (!result || typeof result !== 'object') return;
      for (const key of Object.keys(cascades)) {
        for (const value of result[key] ?? []) if (!cascades[key].includes(value)) cascades[key].push(value);
      }
    };
    let changed = false;
    let addedTask = null;
    const base = { ticketKey };
    if (settings.claim !== undefined) { base.claim = settings.claim === true; changed = true; }
    if (settings.claimedBy !== undefined) {
      base.claimedBy = settings.claimedBy === null ? null : String(settings.claimedBy).trim() === '' ? null : String(settings.claimedBy).trim().slice(0, 80);
      changed = true;
    }
    if (requestedStatus !== undefined && requestedStatus !== 'done') { base.status = requestedStatus; changed = true; }
    if (settings.claim === true && requestedStatus === undefined && (current.status === 'backlog' || current.status === 'ready')) { base.status = 'in_progress'; changed = true; }
    if (sprintChanged) { base.sprintId = sprintId; changed = true; }
    if (typeof settings.note === 'string' && settings.note.trim() !== '') { base.comment = settings.note.trim().slice(0, 4000); changed = true; }
    if (forceOverride) base.forceOverride = true;
    if (changed) {
      try { const result = await this.store.updateTask(base, actor); mergeCascade(result); } catch (error) { throw mapError(error); }
    }
    if (typeof settings.addTask === 'string' && settings.addTask.trim() !== '') {
      try { addedTask = await this.store.addTask({ ticketKey, title: settings.addTask.trim() }, actor); } catch (error) { throw mapError(error); }
      changed = true;
    }
    const taskChanged = settings.isDone !== undefined || settings.handoffDelta !== undefined;
    if (taskChanged && task) {
      const args = { ticketKey, taskKey: task.taskKey, ...(forceOverride ? { forceOverride: true } : {}) };
      if (settings.isDone !== undefined) args.isDone = settings.isDone === true;
      if (settings.handoffDelta !== undefined) args.handoffDelta = String(settings.handoffDelta).trim().slice(0, 4000);
      if (!args.isDone && args.handoffDelta === undefined) throw new BoardError('VALIDATION_ERROR', 'nothing to change on the task');
      try { const result = await this.store.updateTask(args, actor); mergeCascade(result); } catch (error) { throw mapError(error); }
      changed = true;
    }
    if (requestedStatus === 'done') {
      try { const result = await this.store.updateTask({ ticketKey, status: 'done', ...(forceOverride ? { forceOverride: true } : {}) }, actor); mergeCascade(result); } catch (error) { throw mapError(error); }
      changed = true;
    } else if (requestedStatus === undefined && taskChanged) {
      const afterTask = await this._findTicket(ticketKey);
      const allDone = afterTask.ticket.tasks.length > 0 && afterTask.ticket.tasks.every((t) => t.isDone === true);
      if (allDone && afterTask.ticket.status !== 'done') {
        try { const result = await this.store.updateTask({ ticketKey, status: 'done', ...(forceOverride ? { forceOverride: true } : {}) }, actor); mergeCascade(result); } catch (error) { throw mapError(error); }
      } else if (!allDone && afterTask.ticket.status === 'done') {
        try { const result = await this.store.updateTask({ ticketKey, status: 'in_progress', ...(forceOverride ? { forceOverride: true } : {}) }, actor); mergeCascade(result); } catch (error) { throw mapError(error); }
      }
    }
    if (!changed) throw new BoardError('INVALID_INPUT', 'nothing to change; pass claim, status, sprint, addTask, isDone, handoffDelta, or note');
    const after = await this._findTicket(ticketKey);
    await this._remember();
    return {
      updated: true,
      ticketKey: after.ticket.ticketKey,
      status: after.ticket.status,
      claimedBy: after.ticket.claimedBy ?? null,
      sprintId: after.ticket.sprintId ?? null,
      tasks: after.ticket.tasks.map((t) => ({ taskKey: shortTaskKey(after.ticket.ticketKey, t.taskKey), isDone: t.isDone === true })),
      ...(addedTask ? { addedTask: { taskKey: shortTaskKey(ticketKey, addedTask.task.taskKey), title: addedTask.task.title } } : {}),
      ...cascades,
    };
  }

  async verifyTask(payload = {}, options = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const ticketKeyInput = typeof settings.ticketKey === 'string' ? settings.ticketKey.trim() : '';
    if (ticketKeyInput === '') throw new BoardError('VALIDATION_ERROR', 'ticketKey is required');
    const loaded = await this._findTicket(ticketKeyInput);
    const ticket = loaded.ticket;
    const ticketKey = ticket.ticketKey;
    if (typeof settings.taskKey !== 'string' || settings.taskKey.trim() === '') throw new BoardError('VALIDATION_ERROR', 'taskKey is required');
    const taskKey = fullTaskKey(ticketKey, settings.taskKey);
    const task = ticket.tasks.find((t) => t.taskKey.toUpperCase() === taskKey.toUpperCase() || t.id === settings.taskKey);
    if (!task) throw new BoardError('NOT_FOUND', 'task ' + settings.taskKey + ' is not on ' + ticketKey);
    const verdict = typeof settings.verdict === 'string' ? settings.verdict.trim() : '';
    if (verdict !== 'pass' && verdict !== 'fail') throw new BoardError('VALIDATION_ERROR', 'verdict must be pass or fail');
    const evidence = typeof settings.evidence === 'string' ? settings.evidence.trim() : '';
    if (evidence === '') throw new BoardError('VALIDATION_ERROR', 'evidence is required');
    const actorRaw = options.actor ?? settings.actor;
    const actor = typeof actorRaw === 'string' ? actorRaw.trim() : '';
    if (actor === '') throw new BoardError('VALIDATION_ERROR', 'actor is required');
    // Closed-task rule (TICKETBO-3.T2): a verdict may only be recorded on a task
    // that is closed and already carries a saved handoff delta.
    if (task.isDone !== true) throw new BoardError('VALIDATION_ERROR', 'cannot verify ' + task.taskKey + ': task is not closed');
    const savedDelta = typeof task.handoffDelta === 'string' ? task.handoffDelta.trim() : '';
    if (savedDelta === '') throw new BoardError('VALIDATION_ERROR', 'cannot verify ' + task.taskKey + ': task has no saved handoff delta');
    // Actor-independence rule: the verifier must be independent of the worker, so
    // a claimant cannot verify (sign off on) their own claim.
    const claimant = typeof ticket.claimedBy === 'string' ? ticket.claimedBy.trim() : '';
    if (claimant !== '' && claimant.toUpperCase() === actor.toUpperCase()) {
      throw new BoardError('VALIDATION_ERROR', 'cannot verify ' + task.taskKey + ': the verifier must be independent of the worker; claimant ' + claimant + ' cannot verify their own work (self-sign-off rejected)');
    }
    // Persist through vault-store only: updateTask writes verifiedBy/verifyVerdict/
    // verifyEvidence on the task and appends the single 'Verify: ...' kind 'system'
    // log, so no extra system log is appended here.
    try {
      await this.store.updateTask({ ticketKey, taskKey: task.taskKey, verifiedBy: actor, verifyVerdict: verdict, verifyEvidence: evidence }, actor);
    } catch (error) { throw mapError(error); }
    await this._remember();
    return { updated: true, ticketKey, taskKey: task.taskKey, verdict, verifiedBy: actor, verifyEvidence: evidence, isDone: true };
  }

  /**
   * TICKETBO-4.T2 fail routing: reopen a task that an independent verifier
   * failed, through vault-store only. The evidence is appended as a 'comment'
   * log on the task and the reopen is attributed to the actor 'verifier';
   * vault-store clears the task's verdict fields on reopen, so the redo can be
   * verified in a fresh round. When the reopen leaves the ticket without its
   * last done task, the ticket steps back out of 'done' (mirroring
   * updateTicket) so the board and the Pull agree on the open work.
   */
  async reopenFailedVerification(payload = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const ticketKeyInput = typeof settings.ticketKey === 'string' ? settings.ticketKey.trim() : '';
    if (ticketKeyInput === '') throw new BoardError('VALIDATION_ERROR', 'ticketKey is required');
    const loaded = await this._findTicket(ticketKeyInput);
    const ticket = loaded.ticket;
    if (typeof settings.taskKey !== 'string' || settings.taskKey.trim() === '') throw new BoardError('VALIDATION_ERROR', 'taskKey is required');
    const taskKey = fullTaskKey(ticket.ticketKey, settings.taskKey);
    const task = ticket.tasks.find((t) => t.taskKey.toUpperCase() === taskKey.toUpperCase() || t.id === settings.taskKey);
    if (!task) throw new BoardError('NOT_FOUND', 'task ' + settings.taskKey + ' is not on ' + ticket.ticketKey);
    const evidence = typeof settings.evidence === 'string' ? settings.evidence.trim() : '';
    if (evidence === '') throw new BoardError('VALIDATION_ERROR', 'evidence is required');
    const actor = 'verifier';
    const comment = ('Verification failed - reopening for rework. Evidence: ' + evidence).slice(0, 4000);
    try {
      await this.store.updateTask({ ticketKey: ticket.ticketKey, taskKey: task.taskKey, isDone: false, comment }, actor);
    } catch (error) { throw mapError(error); }
    const after = await this._findTicket(ticket.ticketKey);
    const allDone = after.ticket.tasks.length > 0 && after.ticket.tasks.every((t) => t.isDone === true);
    if (!allDone && after.ticket.status === 'done') {
      try { await this.store.updateTask({ ticketKey: ticket.ticketKey, status: 'in_progress' }, actor); } catch (error) { throw mapError(error); }
    }
    await this._remember();
    const final = await this._findTicket(ticket.ticketKey);
    return { reopened: true, ticketKey: final.ticket.ticketKey, taskKey: task.taskKey, status: final.ticket.status };
  }

  async editBlocker(payload = {}, options = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const action = String(settings.action ?? '').trim();
    const ticketKey = String(settings.ticketKey ?? '').trim();
    const blockedByTicketKey = String(settings.blockedByTicketKey ?? '').trim();
    if (!ticketKey || !blockedByTicketKey) throw new BoardError('VALIDATION_ERROR', 'ticketKey and blockedByTicketKey are required');
    const actor = options.actor ?? 'agent';
    try {
      if (action === 'link') {
        const result = await this.store.flagBlocker({ ticketKey, blockedByTicketKey, ...(settings.reason !== undefined ? { reason: String(settings.reason).trim().slice(0, 500) } : {}) }, actor);
        await this._remember();
        return result;
      }
      if (action === 'unlink') {
        const result = await this.store.unflagBlocker({ ticketKey, blockedByTicketKey }, actor);
        await this._remember();
        return result;
      }
    } catch (error) { throw mapError(error); }
    throw new BoardError('INVALID_INPUT', 'action must be link or unlink');
  }

  async _findSprint(ref, projectRef) {
    const project = projectRef === undefined || projectRef === '' ? null : await this._resolveProject(projectRef);
    const projects = project ? [project] : await this.store.listProjects();
    const wanted = String(ref ?? '').trim().toLowerCase();
    for (const p of projects) {
      const board = await this.store.getBoard({ projectId: p.id, includeLogs: false });
      if ('unchanged' in board) continue;
      const sprint = board.sprints.find((s) => s.id === ref || s.name.toLowerCase() === wanted);
      if (sprint) return { project: p, sprint, board };
    }
    throw new BoardError('NOT_FOUND', 'sprint ' + String(ref ?? '') + ' does not exist');
  }

  async editSprint(payload = {}, options = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const action = String(settings.action ?? '').trim();
    const actor = options.actor ?? 'agent';
    if (action === 'create') {
      const name = typeof settings.name === 'string' ? settings.name.trim() : '';
      if (name === '') throw new BoardError('VALIDATION_ERROR', 'name is required');
      const project = await this._ensureProjectForImport({ project: settings.project, projectName: settings.projectName });
      try {
        const result = await this.store.createSprint({ projectId: project.id, name, ...(typeof settings.goal === 'string' && settings.goal.trim() !== '' ? { goal: settings.goal.trim().slice(0, 800) } : {}) });
        await this._remember();
        return { sprint: toLegacySprint(result.sprint, project) };
      } catch (error) { throw mapError(error); }
    }
    if (action === 'rename') {
      const found = await this._findSprint(settings.sprint, settings.project);
      try {
        const result = await this.store.renameSprint({ projectId: found.project.id, sprintId: found.sprint.id, name: String(settings.name ?? '') });
        await this._remember();
        return { sprint: toLegacySprint(result.sprint, found.project) };
      } catch (error) { throw mapError(error); }
    }
    if (action === 'complete') {
      const found = await this._findSprint(settings.sprint, settings.project);
      if (isSprintClosed(found.sprint)) throw new BoardError('SPRINT_ALREADY_COMPLETED', 'sprint ' + found.sprint.name + ' is already ' + found.sprint.status);
      const open = openSprintTasks(found.board, found.sprint);
      if (open.length > 0) {
        const extra = open.length > 10 ? ' (+' + String(open.length - 10) + ' more)' : '';
        throw new BoardError('SPRINT_INCOMPLETE', 'sprint ' + found.sprint.name + ' still has open tasks: ' + open.slice(0, 10).join(', ') + extra);
      }
      try {
        const result = await this.store.completeSprint({ projectId: found.project.id, sprintId: found.sprint.id }, actor);
        await this._remember();
        return { sprint: toLegacySprint(result.completedSprint, found.project) };
      } catch (error) { throw mapError(error); }
    }
    if (action === 'delete') {
      const found = await this._findSprint(settings.sprint, settings.project);
      const assigned = found.board.tickets.filter((t) => t.sprintId === found.sprint.id);
      const ticketAction = settings.ticketAction ?? (assigned.length === 0 ? 'none' : 'delete_tickets');
      try {
        const result = await this.store.deleteSprint({ projectId: found.project.id, sprintId: found.sprint.id, ticketAction, confirmName: settings.confirmName });
        await this._remember();
        return { ...result, deletedTickets: result.deletedTicketIds?.length ?? 0, ticketKeys: assigned.map((t) => t.ticketKey) };
      } catch (error) { throw mapError(error); }
    }
    throw new BoardError('INVALID_INPUT', 'action must be create, rename, complete, or delete');
  }

  /** Delete a whole project after the caller types its exact display name. */
  async deleteProject(payload = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const ref = String(settings.project ?? settings.projectId ?? settings.key ?? '').trim();
    if (ref === '') throw new BoardError('VALIDATION_ERROR', 'project is required');
    const project = await this._resolveProject(ref, { optional: false });
    try {
      const result = await this.store.deleteProject({
        projectId: project.id,
        confirmName: typeof settings.confirmName === 'string' ? settings.confirmName : '',
      });
      const cancelledPullId = await this._cancelActiveRunForDeletedProject(project.id);
      await this._remember();
      return {
        ...result,
        project: legacyProject(project),
        ...(cancelledPullId !== null ? { cancelledPullId } : {}),
      };
    } catch (error) { throw mapError(error); }
  }

  /** A deleted project must not leave an invisible active/paused Pull behind. */
  async _cancelActiveRunForDeletedProject(projectId) {
    return this.mutateRuntime((runtime) => {
      const run = runtime.activeRun;
      if (run === null || typeof run !== 'object' || run.projectId !== projectId) return null;
      const at = new Date().toISOString();
      runtime.history.push({
        ...run,
        status: 'cancelled',
        cancelledAt: at,
        updatedAt: at,
        currentTask: null,
        sessionId: null,
        error: { code: 'PROJECT_DELETED', message: 'The project for this pull was deleted.' },
      });
      runtime.activeRun = null;
      return run.id ?? null;
    });
  }

  async createOrRenameProject(payload = {}) {
    const settings = payload !== null && typeof payload === 'object' ? payload : {};
    const name = String(settings.name ?? '').trim();
    if (name === '') throw new BoardError('VALIDATION_ERROR', 'name is required');
    const ref = String(settings.project ?? settings.key ?? '').trim();
    let existing = null;
    try { existing = await this._resolveProject(ref || name); } catch (error) { if (!(error instanceof BoardError) || error.code !== 'NOT_FOUND') throw error; }
    try {
      if (existing) {
        if (existing.name === name) return { project: legacyProject(existing) };
        const result = await this.store.renameProject({ projectId: existing.id, name });
        await this._remember();
        return { project: legacyProject(result.project) };
      }
      await this.store.ensureInitialized();
      const project = await this.store.createProject({
        name, keyPrefix: derivePrefix(settings.key || settings.keyPrefix || name),
        ...(typeof settings.description === 'string' && settings.description.trim() !== '' ? { description: settings.description.trim() } : {}),
        ...(typeof settings.repoPath === 'string' && settings.repoPath.trim() !== '' ? { repoPath: settings.repoPath.trim().slice(0, 400) } : {}),
      });
      await this._remember();
      return { project: legacyProject(project) };
    } catch (error) { throw mapError(error); }
  }

  /** Poll helper: detect Obsidian edits, record human completions, and let the host advance Pulls. */
  async checkExternalChanges() {
    const boards = await this.loadSnapshots();
    const fingerprint = structuralFingerprint(boards);
    if (this._lastFingerprint === null) {
      this._lastSnapshots = boards;
      this._lastFingerprint = fingerprint;
      return { changed: false, externalCompleted: [] };
    }
    if (fingerprint === this._lastFingerprint) return { changed: false, externalCompleted: [] };
    const previous = new Map();
    for (const board of this._lastSnapshots ?? []) for (const ticket of board.tickets) for (const task of ticket.tasks) previous.set(task.id, task.isDone === true);
    const externalCompleted = [];
    for (const board of boards) {
      for (const ticket of board.tickets) {
        for (const task of ticket.tasks) {
          if (previous.get(task.id) === false && task.isDone === true) {
            externalCompleted.push({ projectId: board.project.id, ticketKey: ticket.ticketKey, taskKey: task.taskKey });
          }
        }
      }
    }
    this._lastSnapshots = boards;
    this._lastFingerprint = fingerprint;
    for (const completion of externalCompleted) {
      try {
        await this.store.recordExternalTaskCompletion({ ticketKey: completion.ticketKey, taskKey: completion.taskKey, source: 'Obsidian' });
        const current = await this._findTicket(completion.ticketKey);
        const allDone = current.ticket.tasks.length > 0 && current.ticket.tasks.every((t) => t.isDone === true);
        if (allDone && current.ticket.status !== 'done') await this.store.updateTask({ ticketKey: completion.ticketKey, status: 'done', forceOverride: true }, 'human');
      } catch (error) { this.log('could not record Obsidian completion: ' + String(error.message ?? error)); }
    }
    if (externalCompleted.length > 0) {
      this._lastSnapshots = await this.loadSnapshots();
      this._lastFingerprint = structuralFingerprint(this._lastSnapshots);
    }
    return { changed: true, externalCompleted };
  }

  async pauseForVaultError(code, message) {
    return this.mutateRuntime((runtime) => {
      const run = runtime.activeRun;
      if (run === null || run.status !== 'active') return null;
      run.status = 'paused';
      run.pausedAt = new Date().toISOString();
      run.updatedAt = run.pausedAt;
      run.error = { code: String(code || 'VAULT_INVALID'), message: String(message || 'The Obsidian vault could not be read') };
      return JSON.parse(JSON.stringify(run));
    });
  }
}

function legacyProject(project) {
  return { id: project.id, key: project.keyPrefix, name: project.name, repoPath: project.repoPath ?? '', slug: project.slug, description: project.description ?? '' };
}

function toLegacySprint(sprint, project) {
  const state = { tickets: [], sprints: [sprint] };
  const view = sprintView(state, { ...sprint, completedAt: sprint.endedAt ?? null });
  if (project) view.projectId = project.id;
  return view;
}

export function mapError(error) {
  if (error instanceof BoardError) return error;
  const code = error && typeof error.code === 'string' && error.code !== '' ? error.code : 'ERROR';
  const message = error instanceof Error ? error.message : String(error);
  const details = error && error.extra && typeof error.extra === 'object' ? error.extra : undefined;
  return new BoardError(code, message, details);
}

export function runtimePulls(runtime) {
  return runtime && runtime.activeRun ? [runtime.activeRun] : [];
}
