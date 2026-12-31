/**
 * packages/dsh-plugin/metrics.js
 *
 * Read-only "factory" metrics over VibeBoard board snapshots and pull runtime.
 *
 * computeFactoryMetrics(boards, runtime) is a pure, synchronous, deterministic
 * function: it never mutates its inputs, never writes to the vault or runtime
 * file, and never throws on missing/null/malformed input (malformed array
 * entries are skipped). Everything is derived from the existing TicketLog
 * entries and ticket/task timestamps returned by TicketboardEngine.loadSnapshots();
 * there is no new event store and no vault writes.
 *
 * Return shape (plain JSON-serializable object):
 * {
 *   overall: GroupMetrics,            // aggregate over every board passed in
 *   byProject: [                      // one entry per board, in input order
 *     { projectId, keyPrefix, name, slug, ...GroupMetrics }
 *   ],
 *   byType: {                         // always the six canonical ticket types;
 *     feature: GroupMetrics,          // an extra 'other' key appears only when
 *     bug: GroupMetrics,              // tickets carry a non-canonical type
 *     chore: GroupMetrics,
 *     spike: GroupMetrics,
 *     refactor: GroupMetrics,
 *     docs: GroupMetrics
 *   },
 *   pulls: { total, pauseCount, errorCount }  // runtime-level; not per project/type
 * }
 *
 * GroupMetrics:
 * {
 *   tickets: { total, done },
 *   leadTime: { averageMs, medianMs, sampleCount },
 *   firstPassYield: { rate, firstPassCount, doneCount },   // rate = firstPassCount / doneCount
 *   rework: { rate, reopenCount, doneToggleCount },        // rate = reopenCount / doneToggleCount
 *   humanIntervention: { rate, interventionCount, logCount } // rate = interventionCount / logCount
 * }
 *
 * Metric definitions (documented choices):
 * - Done ticket: ticket.status === 'done' (the canonical completion status).
 *   Lead time and first-pass yield are computed over done tickets only.
 * - Lead time (ms): completionTime - ticket.createdAt, where completionTime is
 *   the latest task.completedAt of the ticket, else the createdAt of the latest
 *   status_change log moving the ticket to 'done' (metadata.to === 'done' or a
 *   "Moved X from Y to done" message), else ticket.updatedAt. Tickets whose
 *   timestamps are missing/unparseable (or whose completion predates creation)
 *   are excluded from the sample; averageMs/medianMs are 0 when sampleCount is 0.
 * - First-pass yield: among done tickets, the fraction with no reopen
 *   task_toggle log ("done without reopen"). rate = firstPassCount / doneCount;
 *   0 when there are no done tickets (counts stay 0 so everything is a number).
 * - Rework: a reopen is a task_toggle log whose message shows the task went
 *   back to open (matches /reopen/i - the store writes "Reopened <taskKey>",
 *   migrated legacy logs write "<KEY> T<n> reopened"). doneToggleCount counts
 *   task_toggle logs showing completion (message starts with "Completed" or
 *   matches /\bdone\b/). rate = reopenCount / doneToggleCount (0 when the
 *   denominator is 0). Note: store.getBoard retains only BOARD_LOG_LIMIT (50)
 *   most recent logs per project, so rework detection is limited to that window.
 * - Human-intervention rate: fraction of logs whose actor is not an agent. The
 *   contract says actor != 'agent'; actors 'agent' and 'agent:<harness>' are
 *   treated as agents, every other actor ('human', 'system', missing) counts as
 *   an intervention. rate = interventionCount / logCount; 0 when logCount is 0.
 * - Pulls: records = runtime.activeRun (when an object) plus every object entry
 *   of runtime.history. pauseCount = records with status 'paused'; errorCount =
 *   records with status 'error' or a non-null error field (the engine pauses
 *   failed pulls as status 'paused' + an error object, so a failed pull can
 *   count in both). total = number of records considered.
 * - Per-type breakdown: logs are attributed to a ticket type via their ticket
 *   (ticketId, falling back to ticketKey). Logs whose ticket cannot be resolved
 *   are excluded from byType but still counted in overall and byProject.
 *
 * Empty input yields all-zero groups (rates 0, averages 0) - never NaN.
 *
 * The legacy section below adds the archive baseline side: pairLegacyArchiveFiles,
 * normalizeLegacyBoardSnapshots, normalizeLegacyPullRecords, and
 * computeLegacyBaseline rebuild this same metrics shape from the migration
 * archives in <runtimeDir>/archive, reusing computeFactoryMetrics.
 */

const TICKET_TYPES = ['feature', 'bug', 'chore', 'spike', 'refactor', 'docs'];

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** @param {unknown} value @returns {unknown[]} */
function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** Parse an ISO timestamp to ms; null when missing/unparseable. @param {unknown} value @returns {number | null} */
function parseTimeMs(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** @param {number} numerator @param {number} denominator @returns {number} */
function rate(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

/** @param {number[]} sortedAsc @returns {number} */
function medianMs(sortedAsc) {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

/** @param {unknown} actor @returns {boolean} */
function isAgentActor(actor) {
  const value = typeof actor === 'string' ? actor.trim().toLowerCase() : '';
  return value === 'agent' || value.startsWith('agent:');
}

/** task_toggle log showing a task went back to open. @param {Record<string, unknown>} log @returns {boolean} */
function isReopenLog(log) {
  if (log.kind !== 'task_toggle') return false;
  const message = typeof log.message === 'string' ? log.message : '';
  return /\breopen/i.test(message);
}

/** task_toggle log showing a task was completed. @param {Record<string, unknown>} log @returns {boolean} */
function isDoneToggleLog(log) {
  if (log.kind !== 'task_toggle') return false;
  const message = typeof log.message === 'string' ? log.message : '';
  if (/\breopen/i.test(message)) return false;
  return /^\s*completed\b/i.test(message) || /\bdone\b/i.test(message);
}

/** status_change log moving the ticket to 'done'. @param {Record<string, unknown>} log @returns {boolean} */
function movesTicketToDone(log) {
  if (log.kind !== 'status_change') return false;
  const metadata = asObject(log.metadata);
  if (metadata !== null && typeof metadata.to === 'string' && metadata.to.toLowerCase() === 'done') return true;
  const message = typeof log.message === 'string' ? log.message : '';
  return /\bto\s+done\b/i.test(message);
}

/** @param {(number | null)[]} values @returns {number | null} */
function latestTimestampMs(values) {
  let latest = null;
  for (const ms of values) {
    if (ms === null) continue;
    if (latest === null || ms > latest) latest = ms;
  }
  return latest;
}

/** Index logs by the ticket object they belong to (ticketId, falling back to ticketKey).
 * @param {Record<string, unknown>[]} tickets @param {Record<string, unknown>[]} logs
 * @returns {Map<object, Record<string, unknown>[]>} */
function indexLogsByTicket(tickets, logs) {
  const index = new Map();
  const byId = new Map();
  const byKey = new Map();
  for (const ticket of tickets) {
    if (typeof ticket.id === 'string' && ticket.id !== '') byId.set(ticket.id, ticket);
    if (typeof ticket.ticketKey === 'string' && ticket.ticketKey !== '') byKey.set(ticket.ticketKey.toUpperCase(), ticket);
  }
  for (const log of logs) {
    const ticket = (typeof log.ticketId === 'string' && byId.get(log.ticketId))
      || (typeof log.ticketKey === 'string' && byKey.get(log.ticketKey.toUpperCase()))
      || null;
    if (ticket === null) continue;
    const list = index.get(ticket);
    if (list === undefined) index.set(ticket, [log]);
    else list.push(log);
  }
  return index;
}

/** @returns {Record<string, unknown>} */
function emptyGroupMetrics() {
  return {
    tickets: { total: 0, done: 0 },
    leadTime: { averageMs: 0, medianMs: 0, sampleCount: 0 },
    firstPassYield: { rate: 0, firstPassCount: 0, doneCount: 0 },
    rework: { rate: 0, reopenCount: 0, doneToggleCount: 0 },
    humanIntervention: { rate: 0, interventionCount: 0, logCount: 0 },
  };
}

/** Compute one GroupMetrics over a scoped ticket list and log list.
 * @param {Record<string, unknown>[]} tickets @param {Record<string, unknown>[]} logs
 * @param {Map<object, Record<string, unknown>[]>} logsByTicket */
function computeGroupMetrics(tickets, logs, logsByTicket) {
  const group = emptyGroupMetrics();
  const doneTickets = [];
  const leadTimes = [];
  for (const ticket of tickets) {
    group.tickets.total += 1;
    if (ticket.status !== 'done') continue;
    group.tickets.done += 1;
    doneTickets.push(ticket);
    const ticketLogs = logsByTicket.get(ticket) ?? [];
    const taskCompleted = [];
    for (const task of asArray(ticket.tasks)) {
      const taskObject = asObject(task);
      if (taskObject !== null) taskCompleted.push(parseTimeMs(taskObject.completedAt));
    }
    const doneLogTimes = ticketLogs.filter(movesTicketToDone).map((log) => parseTimeMs(log.createdAt));
    const createdMs = parseTimeMs(ticket.createdAt);
    const completionMs = latestTimestampMs(taskCompleted) ?? latestTimestampMs(doneLogTimes) ?? parseTimeMs(ticket.updatedAt);
    if (createdMs !== null && completionMs !== null && completionMs >= createdMs) leadTimes.push(completionMs - createdMs);
  }
  leadTimes.sort((a, b) => a - b);
  group.leadTime.sampleCount = leadTimes.length;
  if (leadTimes.length > 0) {
    const sum = leadTimes.reduce((acc, ms) => acc + ms, 0);
    group.leadTime.averageMs = sum / leadTimes.length;
    group.leadTime.medianMs = medianMs(leadTimes);
  }
  let firstPassCount = 0;
  for (const ticket of doneTickets) {
    const ticketLogs = logsByTicket.get(ticket) ?? [];
    if (!ticketLogs.some(isReopenLog)) firstPassCount += 1;
  }
  group.firstPassYield.firstPassCount = firstPassCount;
  group.firstPassYield.doneCount = doneTickets.length;
  group.firstPassYield.rate = rate(firstPassCount, doneTickets.length);
  let reopenCount = 0;
  let doneToggleCount = 0;
  for (const log of logs) {
    if (isReopenLog(log)) reopenCount += 1;
    else if (isDoneToggleLog(log)) doneToggleCount += 1;
  }
  group.rework.reopenCount = reopenCount;
  group.rework.doneToggleCount = doneToggleCount;
  group.rework.rate = rate(reopenCount, doneToggleCount);
  let interventionCount = 0;
  for (const log of logs) {
    if (!isAgentActor(log.actor)) interventionCount += 1;
  }
  group.humanIntervention.interventionCount = interventionCount;
  group.humanIntervention.logCount = logs.length;
  group.humanIntervention.rate = rate(interventionCount, logs.length);
  return group;
}

/** Pull pause/error counts over runtime.activeRun + runtime.history records.
 * @param {unknown} runtime @returns {{ total: number, pauseCount: number, errorCount: number }} */
function computePullMetrics(runtime) {
  const result = { total: 0, pauseCount: 0, errorCount: 0 };
  const runtimeObject = asObject(runtime) ?? {};
  const records = [];
  const activeRun = asObject(runtimeObject.activeRun);
  if (activeRun !== null) records.push(activeRun);
  for (const entry of asArray(runtimeObject.history)) {
    const record = asObject(entry);
    if (record !== null) records.push(record);
  }
  result.total = records.length;
  for (const record of records) {
    const status = typeof record.status === 'string' ? record.status.toLowerCase() : '';
    if (status === 'paused') result.pauseCount += 1;
    if (status === 'error' || (record.error !== null && record.error !== undefined)) result.errorCount += 1;
  }
  return result;
}

/**
 * Derive read-only factory metrics from board snapshots and pull runtime.
 *
 * @param {unknown} boards - array of board snapshots ({ project, sprints, tickets, logs, version, conflicts })
 *   as returned by TicketboardEngine.loadSnapshots(); archived boards and any number of projects are fine.
 * @param {unknown} runtime - { version, activeRun, history, migration } runtime object.
 * @returns {{ overall: object, byProject: object[], byType: Record<string, object>, pulls: { total: number, pauseCount: number, errorCount: number } }}
 */
export function computeFactoryMetrics(boards = [], runtime = {}) {
  const boardList = asArray(boards).map(asObject).filter((board) => board !== null);
  const allTickets = [];
  const allLogs = [];
  const byProject = [];
  for (const board of boardList) {
    const project = asObject(board.project);
    const tickets = asArray(board.tickets).map(asObject).filter((ticket) => ticket !== null);
    const logs = asArray(board.logs).map(asObject).filter((log) => log !== null);
    allTickets.push(...tickets);
    allLogs.push(...logs);
    byProject.push({
      projectId: project !== null && typeof project.id === 'string' ? project.id : null,
      keyPrefix: project !== null && typeof project.keyPrefix === 'string' ? project.keyPrefix : null,
      name: project !== null && typeof project.name === 'string' ? project.name : null,
      slug: project !== null && typeof project.slug === 'string' ? project.slug : null,
    });
  }
  const globalIndex = indexLogsByTicket(allTickets, allLogs);
  for (let i = 0; i < byProject.length; i += 1) {
    const board = boardList[i];
    const tickets = asArray(board.tickets).map(asObject).filter((ticket) => ticket !== null);
    const logs = asArray(board.logs).map(asObject).filter((log) => log !== null);
    Object.assign(byProject[i], computeGroupMetrics(tickets, logs, globalIndex));
  }
  const buckets = new Map(TICKET_TYPES.map((type) => [type, []]));
  const otherTickets = [];
  for (const ticket of allTickets) {
    const type = typeof ticket.type === 'string' ? ticket.type.trim().toLowerCase() : '';
    const bucket = buckets.get(type);
    if (bucket !== undefined) bucket.push(ticket);
    else otherTickets.push(ticket);
  }
  const bucketLogs = (ticketList) => {
    const logs = [];
    for (const ticket of ticketList) {
      const list = globalIndex.get(ticket);
      if (list !== undefined) logs.push(...list);
    }
    return logs;
  };
  const byType = {};
  for (const type of TICKET_TYPES) {
    const ticketList = buckets.get(type);
    byType[type] = computeGroupMetrics(ticketList, bucketLogs(ticketList), globalIndex);
  }
  if (otherTickets.length > 0) byType.other = computeGroupMetrics(otherTickets, bucketLogs(otherTickets), globalIndex);
  return {
    overall: computeGroupMetrics(allTickets, allLogs, globalIndex),
    byProject,
    byType,
    pulls: computePullMetrics(runtime),
  };
}

/* ------------------------------------------------- legacy archive baseline */

/**
 * Legacy archive normalizer + baseline. The conversion semantics mirror
 * migration.js (buildNotes) so that metrics.js stays import-free: ticket type
 * lowercased through the allowed-type enum (fallback 'feature'), done tasks get
 * completedAt = task.completedAt || ticket.updatedAt, project ids carry the
 * migration's proj_ prefix, and logs become { ticketId, ticketKey,
 * actor: 'migrated', kind, message, createdAt }. Keep these helpers in sync
 * with migration.js.
 *
 * - pairLegacyArchiveFiles(fileNames) pairs legacy-board-<stamp>.json with
 *   legacy-pulls-<stamp>.json by stamp; pullsFile is null when unpaired.
 * - normalizeLegacyBoardSnapshots(legacyBoard) turns one legacy board JSON into
 *   the current board-snapshot shape: one snapshot per legacy project,
 *   { project: { id, keyPrefix, name, slug }, sprints: [], tickets, logs,
 *   version, conflicts }, carrying only the fields computeFactoryMetrics
 *   consumes (identity fields plus status/type/timestamps and task
 *   completedAt). Logs whose ticketKey matches no ticket are skipped: the
 *   migration writes those board-level entries to a legacy activity log file,
 *   never to TicketLogs.
 * - normalizeLegacyPullRecords(pulls) turns the legacy pulls JSON (an array of
 *   runtime-history-shaped records) into records for computePullMetrics; a
 *   missing or malformed list yields [].
 * - computeLegacyBaseline(archives, options) ingests [{ boardFile, board,
 *   pullsFile, pulls }] pairs (board and pulls already parsed by the caller;
 *   unparsable pulls fall back to an empty list; board files that parse to
 *   zero projects are skipped without throwing) and returns { metrics,
 *   archives }: metrics is the computeFactoryMetrics shape over every archive
 *   (all-zero when there are none) and archives lists the ingested source file
 *   names. options.matchesProject(legacyProject) optionally scopes the boards -
 *   and the pulls through the kept project ids - to one project; the archives
 *   list is unaffected by scoping.
 *
 * All of these are pure: they never mutate their inputs and never touch disk.
 */

const LEGACY_STATUSES = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];
const LEGACY_LOG_KINDS = ['status_change', 'claim', 'release', 'task_toggle', 'handoff_delta', 'comment', 'system'];

/** @param {unknown} value @returns {string} */
function legacyText(value) {
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value);
}

/** @param {unknown} raw @param {string[]} allowed @param {string} fallback @returns {string} */
function legacyEnum(raw, allowed, fallback) {
  const value = legacyText(raw).toLowerCase();
  return allowed.includes(value) ? value : fallback;
}

/** @param {unknown} raw @param {string} [fallback] @returns {string} */
function legacyDerivePrefix(raw, fallback = 'VB') {
  const cleaned = legacyText(raw).toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return cleaned === '' ? fallback : cleaned.slice(0, 8);
}

/** @param {string} prefix @param {unknown} raw @param {string} fallback @returns {string} */
function legacyAddPrefix(prefix, raw, fallback) {
  const value = legacyText(raw);
  if (value === '') return fallback;
  return value.startsWith(prefix) ? value : prefix + value;
}

/** Mirror of migration.js normalizeLogKind: same rules, same order. */
function legacyNormalizeLogKind(raw, message) {
  const kind = legacyText(raw).toLowerCase();
  if (LEGACY_LOG_KINDS.includes(kind)) return kind;
  if (kind === 'note' || kind === 'comment') return 'comment';
  if (kind === 'update') {
    if (/\bclaimed\b/i.test(message)) return 'claim';
    if (/\breleased\b/i.test(message)) return 'release';
    if (/\bT\d+\s+(done|reopened)\b/i.test(message)) return 'task_toggle';
  }
  return 'system';
}

/** Pair legacy-board-<stamp>.json names with their legacy-pulls-<stamp>.json file.
 * @param {unknown} fileNames - directory entry names
 * @returns {Array<{ boardFile: string, pullsFile: string | null }>} */
export function pairLegacyArchiveFiles(fileNames = []) {
  const boards = [];
  const pullsByStamp = new Map();
  for (const entry of asArray(fileNames)) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim();
    if (name === '') continue;
    let match = /^legacy-board-(.+)\.json$/.exec(name);
    if (match !== null) { boards.push({ stamp: match[1], name }); continue; }
    match = /^legacy-pulls-(.+)\.json$/.exec(name);
    if (match !== null) pullsByStamp.set(match[1], name);
  }
  boards.sort((a, b) => a.name.localeCompare(b.name));
  return boards.map(({ stamp, name }) => ({ boardFile: name, pullsFile: pullsByStamp.get(stamp) ?? null }));
}

/** Turn one legacy board JSON into current board snapshots (one per legacy project).
 * @param {unknown} legacyBoard
 * @returns {Array<{ project: object, sprints: unknown[], tickets: object[], logs: object[], version: number, conflicts: unknown[] }>} */
export function normalizeLegacyBoardSnapshots(legacyBoard) {
  const board = asObject(legacyBoard);
  if (board === null) return [];
  const oldProjects = asArray(board.projects).map(asObject).filter((project) => project !== null);
  if (oldProjects.length === 0) return [];
  const oldTickets = asArray(board.tickets).map(asObject).filter((ticket) => ticket !== null);
  const oldLogs = asArray(board.logs).map(asObject).filter((log) => log !== null);
  const version = Number.isFinite(Number(board.version)) ? Number(board.version) : 1;
  const snapshots = [];
  for (const [projectIndex, oldProject] of oldProjects.entries()) {
    const oldId = legacyText(oldProject.id) || 'legacy-project-' + String(projectIndex);
    const name = legacyText(oldProject.name) || legacyText(oldProject.key) || 'Imported project';
    const keyPrefix = (legacyText(oldProject.key) || legacyDerivePrefix(name)).toUpperCase().slice(0, 16);
    const tickets = oldTickets
      .filter((ticket) => legacyText(ticket.projectId) === oldId)
      .map((oldTicket, ticketIndex) => {
        const createdAt = legacyText(oldTicket.createdAt);
        const updatedAt = legacyText(oldTicket.updatedAt) || createdAt;
        const tasks = asArray(oldTicket.tasks)
          .map(asObject)
          .filter((task) => task !== null)
          .map((oldTask, taskIndex) => {
            const isDone = oldTask.isDone === true;
            const taskKey = legacyText(oldTask.taskKey) || 'T' + String(taskIndex + 1);
            return {
              id: legacyText(oldTask.id) || 'legacy-task-' + taskKey,
              taskKey,
              isDone,
              ...(isDone ? { completedAt: legacyText(oldTask.completedAt) || updatedAt } : {}),
            };
          });
        return {
          id: legacyText(oldTicket.id) || 'legacy-ticket-' + String(ticketIndex),
          ticketKey: legacyText(oldTicket.ticketKey),
          status: legacyEnum(oldTicket.status, LEGACY_STATUSES, 'backlog'),
          type: legacyEnum(oldTicket.type, TICKET_TYPES, 'feature'),
          createdAt,
          updatedAt,
          tasks,
        };
      });
    const ticketByLowerKey = new Map();
    for (const ticket of tickets) {
      const key = ticket.ticketKey.toLowerCase();
      if (key !== '' && !ticketByLowerKey.has(key)) ticketByLowerKey.set(key, ticket);
    }
    const logs = [];
    for (const oldLog of oldLogs) {
      const key = legacyText(oldLog.ticketKey).toLowerCase();
      if (key === '') continue;
      const ticket = ticketByLowerKey.get(key);
      if (ticket === undefined) continue;
      const message = legacyText(oldLog.text);
      logs.push({
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        actor: 'migrated',
        kind: legacyNormalizeLogKind(oldLog.kind, message),
        message,
        createdAt: legacyText(oldLog.at) || ticket.createdAt,
      });
    }
    snapshots.push({
      project: {
        id: legacyAddPrefix('proj_', oldId, 'legacy-project-' + String(projectIndex)),
        keyPrefix,
        name,
        slug: keyPrefix.toLowerCase(),
      },
      sprints: [],
      tickets,
      logs,
      version,
      conflicts: [],
    });
  }
  return snapshots;
}

/** Turn legacy pulls JSON (an array) into runtime-history records.
 * @param {unknown} pulls @returns {Array<Record<string, unknown>>} */
export function normalizeLegacyPullRecords(pulls) {
  const records = [];
  asArray(pulls).forEach((entry, index) => {
    const record = asObject(entry);
    if (record === null) return;
    const status = legacyText(record.status);
    records.push({
      ...record,
      id: legacyText(record.id) || 'legacy-pull-' + String(index),
      status: status === 'active' ? 'cancelled' : status === '' ? 'completed' : status,
    });
  });
  return records;
}

/**
 * Compute the legacy baseline over parsed archive pairs.
 * @param {unknown} archives - [{ boardFile?, board?, pullsFile?, pulls? }] with board/pulls already parsed
 * @param {{ matchesProject?: (legacyProject: object) => boolean }} [options]
 * @returns {{ metrics: object, archives: Array<{ boardFile: string | null, pullsFile: string | null }> }}
 */
export function computeLegacyBaseline(archives = [], options = {}) {
  const settings = asObject(options) ?? {};
  const matchesProject = typeof settings.matchesProject === 'function' ? settings.matchesProject : null;
  const boards = [];
  const pulls = [];
  const used = [];
  for (const entry of asArray(archives)) {
    const item = asObject(entry);
    if (item === null) continue;
    const snapshots = normalizeLegacyBoardSnapshots(item.board);
    if (snapshots.length === 0) continue;
    boards.push(...snapshots);
    pulls.push(...normalizeLegacyPullRecords(item.pulls));
    used.push({
      boardFile: typeof item.boardFile === 'string' ? item.boardFile : null,
      pullsFile: typeof item.pullsFile === 'string' ? item.pullsFile : null,
    });
  }
  let scopedBoards = boards;
  let scopedPulls = pulls;
  if (matchesProject !== null) {
    scopedBoards = boards.filter((board) => matchesProject(board.project) === true);
    const keptIds = new Set(scopedBoards.map((board) => board.project.id));
    scopedPulls = pulls.filter((pull) => keptIds.has(pull.projectId));
  }
  const metrics = computeFactoryMetrics(scopedBoards, { version: 1, activeRun: null, history: scopedPulls, migration: null });
  return { metrics, archives: used };
}
