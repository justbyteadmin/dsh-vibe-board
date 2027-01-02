import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  computeTicketBlockerDetails,
  diffProjectBlockerCascade,
  extractHandoffHeading,
  formatHydratedTaskPrompt,
  parseHandoffMarkdown,
  TaskKeySchema,
  toTaskSummary,
  VerifyVerdictSchema,
  wouldCreateDependencyCycle,
  type BoardSnapshot,
  type ParsedHandoffTask,
  type ParsedHandoffTicket,
  type Project,
  type Sprint,
  type SprintStatus,
  type SprintDeleteTicketAction,
  type TaskSummary,
  type Ticket,
  type TicketLog,
  type TicketLogKind,
  type TicketSource,
  type TicketStatus,
  type TicketTask,
  type UpstreamDelta,
  type VerifyVerdict,
} from '@vibeboard/shared';
import { z } from 'zod';
import { BOARD_BASE_FILENAME, BOARD_OVERVIEW_BASE_FILENAME, renderProjectBoardBase, renderVaultOverviewBase } from './bases.js';
import { checkVaultHealth, defaultStateDir, findConflictFiles, withVaultLock, writeFileDirectWithRetry, type LockOptions, type VaultHealth } from './fs_safe.js';
import { serializeProjectNote, serializeSprintNote, serializeTicketNote, type ProjectNoteData, type SprintNoteData } from './markdown.js';
import { attachmentsDir, listProjectHandles, projectNotePath, readProjectBundle, removeVaultNote, removeVaultTree, sprintNotePath, ticketNotePath, writeVaultNote, type ProjectBundle, type ProjectHandle, type TicketEntry } from './note_io.js';
import { BLOCKED_RESTRICTED_STATUSES, BOARD_LOG_LIMIT, MAX_ATTACHMENT_BYTES, VaultStoreError, hydrateBlockerMeta, missingDefinitionOfReadyFields, normalizeTicketStatus, normalizeTitleKey, parseTaskNumber, parseTicketNumber, slugifyProjectName, toBlockerInputs, toProjectShape, toSprintShape, type VaultContext } from './store_util.js';

export { VaultStoreError, normalizeTicketStatus, slugifyProjectName } from './store_util.js';
export type { VaultStoreErrorCode } from './store_util.js';

export interface VaultStoreOptions {
  vaultPath: string;
  stateDir?: string;
  lockOptions?: Partial<LockOptions>;
  now?: () => string;
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CreateProjectInput {
  name: string;
  slug?: string;
  keyPrefix?: string;
  description?: string;
  repoPath?: string;
}

export interface BoardResult extends BoardSnapshot {
  conflicts: string[];
}

export type GetBoardResult = BoardResult | { unchanged: true; version: number };

export interface BlockerCascade {
  unblockedTickets: string[];
  unblockedTasks: string[];
  reblockedTickets: string[];
  reblockedTasks: string[];
}

export interface UpdateTaskArgs {
  ticketKey?: string;
  taskKey?: string;
  claim?: boolean;
  claimedBy?: string | null;
  status?: string;
  isDone?: boolean;
  sprintId?: string | null;
  handoffDelta?: string;
  verifiedBy?: string;
  verifyVerdict?: VerifyVerdict;
  verifyEvidence?: string;
  comment?: string;
  prUrl?: string;
  forceOverride?: boolean;
}

export interface UpdateTaskResult extends BlockerCascade {
  updated: true;
  ticketKey: string;
  status: TicketStatus;
  claimedBy: string | null;
  sprintId: string | null;
  taskKey?: string;
  isDone?: boolean;
  logCount: number;
}

export interface ListTasksArgs {
  projectId?: string;
  sprintId?: string;
  ticketKey?: string;
  status?: TicketStatus;
  isDone?: boolean;
  limit?: number;
  offset?: number;
}

export interface TicketSpecResult {
  prompt: string;
  structuredContent: Record<string, unknown>;
}

export interface FlagBlockerInput {
  ticketKey: string;
  blockedByTicketKey: string;
  reason?: string;
}

export interface FlagBlockerResult {
  linked: true;
  alreadyLinked: boolean;
  dependencyId?: string;
  ticketKey: string;
  blockedByTicketKey: string;
}

export interface ImportHandoffArgs {
  projectId: string;
  markdown: string;
  targetStatus?: string;
  upsert?: boolean;
  sprintId?: string | null;
  sprintName?: string;
  sprintGoal?: string;
  harness?: string;
  source?: TicketSource;
}

export interface ImportHandoffResult {
  projectId: string;
  project: Project;
  sprintId: string | null;
  sprint: Sprint | null;
  sprintChanged: boolean;
  results: Array<{ action: 'created' | 'upserted'; ticket: Ticket }>;
}

export interface SaveAttachmentInput {
  projectId: string;
  filename: string;
  bytes: Uint8Array | ArrayBuffer;
  contentType?: string;
}

export interface SaveAttachmentResult {
  key: string;
  relativePath: string;
  obsidianEmbed: string;
  bytes: number;
}

export interface DeleteSprintInput {
  ticketAction?: SprintDeleteTicketAction;
  confirmName?: string;
}

export interface DeleteProjectResult {
  deleted: true;
  projectId: string;
  projectName: string;
  slug: string;
  deletedSprints: number;
  deletedTickets: number;
  deletedAttachments: number;
}

export interface DeleteSprintResult {
  deleted: true;
  sprintId: string;
  ticketAction: SprintDeleteTicketAction;
  affectedTicketCount: number;
  deletedTicketIds: string[];
  unassignedTicketIds: string[];
}

export interface DeleteTicketInput {
  ticketKey: string;
  confirmTicketKey?: string;
}

export interface DeleteTicketResult {
  deleted: true;
  ticketId: string;
  ticketKey: string;
  deletedTaskCount: number;
  cleanedBlockerRefs: string[];
  unblockedTickets: string[];
  unblockedTasks: string[];
}

export interface DeleteTaskInput {
  taskKey: string;
  ticketKey?: string;
}

export interface DeleteTaskResult {
  deleted: true;
  ticketKey: string;
  taskId: string;
  taskKey: string;
  remainingTaskCount: number;
  cleanedBlockerRefs: string[];
  unblockedTickets: string[];
  unblockedTasks: string[];
}

function okJson(data: unknown): McpToolCallResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function errJson(code: string, message: string, extra?: Record<string, unknown>): McpToolCallResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: message, code, ...extra }) }] };
}

export const MCP_TOOL_NAMES = [
  'list_projects',
  'import_handoff',
  'list_tasks',
  'get_ticket_spec',
  'update_task',
  'flag_blocker',
  'get_board',
  'complete_sprint',
  'rename_sprint',
  'rename_project',
  'add_task',
  'unflag_blocker',
  'delete_ticket',
  'delete_task',
] as const;

const ListProjectsArgsSchema = z.object({}).strict();

const ImportHandoffArgsSchema = z.object({
  projectId: z.string().trim().min(1),
  markdown: z.string().min(1),
  targetStatus: z.string().trim().min(1).optional(),
  upsert: z.boolean().optional(),
  sprintId: z.string().trim().min(1).nullable().optional(),
  sprintName: z.string().trim().min(1).optional(),
  sprintGoal: z.string().trim().min(1).optional(),
  harness: z.string().trim().min(1).optional(),
}).strict();

const ListTasksArgsSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  sprintId: z.string().trim().min(1).optional(),
  ticketKey: z.string().trim().min(1).optional(),
  status: z.enum(['backlog', 'ready', 'in_progress', 'in_review', 'done']).optional(),
  isDone: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
}).strict();

const GetTicketSpecArgsSchema = z.object({
  taskKey: z.string().trim().min(1).optional(),
  ticketKey: z.string().trim().min(1).optional(),
}).strict().refine((v) => v.taskKey !== undefined || v.ticketKey !== undefined, {
  message: 'taskKey or ticketKey is required',
});

const UpdateTaskArgsSchema = z.object({
  ticketKey: z.string().trim().min(1).optional(),
  taskKey: z.string().trim().min(1).optional(),
  claim: z.boolean().optional(),
  claimedBy: z.string().trim().min(1).nullable().optional(),
  status: z.string().trim().min(1).optional(),
  isDone: z.boolean().optional(),
  sprintId: z.string().trim().min(1).nullable().optional(),
  handoffDelta: z.string().optional(),
  verifiedBy: z.string().trim().min(1).optional(),
  verifyVerdict: VerifyVerdictSchema.optional(),
  verifyEvidence: z.string().optional(),
  comment: z.string().trim().min(1).optional(),
  prUrl: z.string().trim().min(1).optional(),
  forceOverride: z.boolean().optional().default(false),
}).strict().refine((v) => v.ticketKey !== undefined || v.taskKey !== undefined, {
  message: 'ticketKey or taskKey is required',
});

const FlagBlockerArgsSchema = z.object({
  ticketKey: z.string().trim().min(1),
  blockedByTicketKey: z.string().trim().min(1),
  reason: z.string().trim().min(1).optional(),
}).strict();

const GetBoardArgsSchema = z.object({
  projectId: z.string().trim().min(1),
  ifVersion: z.number().int().min(0).optional(),
  includeLogs: z.boolean().optional(),
}).strict();

const CompleteSprintArgsSchema = z.object({
  projectId: z.string().trim().min(1),
  sprintId: z.string().trim().min(1).optional(),
}).strict();

const RenameSprintArgsSchema = z.object({
  projectId: z.string().trim().min(1),
  sprintId: z.string().trim().min(1),
  name: z.string().trim().min(1),
}).strict();

const RenameProjectArgsSchema = z.object({
  projectId: z.string().trim().min(1),
  name: z.string().trim().min(1),
}).strict();

const AddTaskArgsSchema = z.object({
  ticketKey: z.string().trim().min(1),
  title: z.string().trim().min(1),
}).strict();

const UnflagBlockerArgsSchema = z.object({
  ticketKey: z.string().trim().min(1),
  blockedByTicketKey: z.string().trim().min(1),
}).strict();

const DeleteTicketArgsSchema = z.object({
  ticketKey: z.string().trim().min(1),
  confirmTicketKey: z.string().trim().min(1).optional(),
}).strict();

const DeleteTaskArgsSchema = z.object({
  taskKey: z.string().trim().min(1),
  ticketKey: z.string().trim().min(1).optional(),
}).strict();

interface ResolvedTicket {
  handle: ProjectHandle;
  bundle: ProjectBundle;
  entry: TicketEntry;
}

function toBlockerDetailsMap(tickets: readonly Ticket[]) {
  return computeTicketBlockerDetails(toBlockerInputs(tickets));
}

function collectUpstreamDeltas(tickets: readonly Ticket[], ticket: Ticket, task: TicketTask | null): UpstreamDelta[] {
  const refs = new Set<string>([...ticket.blockedBy, ...(task ? task.blockedBy : [])]);
  const deltas: UpstreamDelta[] = [];
  const seen = new Set<string>();
  for (const candidate of tickets) {
    for (const candidateTask of candidate.tasks) {
      if (!refs.has(candidateTask.taskKey) || seen.has(candidateTask.taskKey)) continue;
      const delta = candidateTask.handoffDelta;
      if (delta === undefined || delta.trim().length === 0) continue;
      seen.add(candidateTask.taskKey);
      deltas.push({ taskKey: candidateTask.taskKey, title: candidateTask.title, handoffDelta: delta });
    }
  }
  return deltas;
}

function makeLog(
  ticket: Ticket,
  actor: string,
  kind: TicketLogKind,
  message: string,
  now: string,
  options: { taskKey?: string; metadata?: Record<string, unknown> } = {},
): TicketLog {
  return {
    id: 'log_' + randomUUID(),
    ticketId: ticket.id,
    ticketKey: ticket.ticketKey,
    ...(options.taskKey !== undefined ? { taskKey: options.taskKey } : {}),
    actor,
    kind,
    message,
    ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
    createdAt: now,
  };
}

export class ObsidianVaultStore {
  readonly vaultPath: string;
  readonly stateDir: string;
  readonly locksDir: string;
  readonly backupsDir: string;
  private readonly clock: () => string;
  private readonly locks: LockOptions;

  constructor(options: VaultStoreOptions) {
    this.vaultPath = path.resolve(options.vaultPath);
    this.stateDir = path.resolve(options.stateDir ?? defaultStateDir(''));
    this.locksDir = path.join(this.stateDir, 'locks');
    this.backupsDir = path.join(this.stateDir, 'backups');
    this.clock = options.now ?? (() => new Date().toISOString());
    this.locks = { stateDir: this.locksDir, ...(options.lockOptions ?? {}) };
  }

  private ctx(): VaultContext {
    return {
      vaultPath: this.vaultPath,
      locksDir: this.locksDir,
      backupsDir: this.backupsDir,
      now: () => this.clock(),
      withLock: (fn) => withVaultLock(this.vaultPath, this.locks, fn),
      writeNote: (filePath, content) => writeVaultNote(this.vaultPath, this.backupsDir, filePath, content),
    };
  }

  private async resolveProject(ref: string): Promise<ProjectHandle> {
    const trimmed = ref.trim();
    if (trimmed.length === 0) throw new VaultStoreError('VALIDATION_ERROR', 'projectId is required');
    const handles = await listProjectHandles(this.vaultPath);
    const upper = trimmed.toUpperCase();
    const lower = trimmed.toLowerCase();
    const found = handles.find((h) =>
      h.state.id === trimmed ||
      h.state.slug.toLowerCase() === lower ||
      h.state.keyPrefix.toUpperCase() === upper ||
      h.state.name.trim().toLowerCase() === lower,
    );
    if (!found) throw new VaultStoreError('NOT_FOUND', 'Project not found: ' + trimmed);
    return found;
  }

  private async loadBundle(handle: ProjectHandle): Promise<ProjectBundle> {
    return readProjectBundle(handle.dir);
  }

  private async writeProjectState(dir: string, state: ProjectNoteData): Promise<void> {
    await this.ctx().writeNote(projectNotePath(dir), serializeProjectNote(state));
  }

  private async persistTicket(dir: string, entry: TicketEntry): Promise<void> {
    const content = serializeTicketNote(entry.ticket, entry.logs, {
      customSections: entry.customSections,
      notes: entry.ticket.notes,
      ...(entry.nextTaskNumber !== undefined ? { nextTaskNumber: entry.nextTaskNumber } : {}),
    });
    await this.ctx().writeNote(ticketNotePath(dir, entry.ticket.ticketKey), content);
  }

  /**
   * Strips dead `blockedBy` references (from both tickets and their tasks) that
   * point at deleted ticket/task keys, appends a system log to every modified
   * downstream ticket, persists them, and reports the resulting cascade diff.
   */
  private async cleanDeletedBlockerRefs(
    dir: string,
    remaining: readonly TicketEntry[],
    deletedRefKeys: ReadonlySet<string>,
    now: string,
    actor: string,
  ): Promise<{
    cleanedBlockerRefs: string[];
    unblockedTickets: string[];
    unblockedTasks: string[];
    updatedTickets: Map<string, Ticket>;
  }> {
    const before = remaining.map((entry) => entry.ticket);
    const cleanedBlockerRefs: string[] = [];
    const seenCleaned = new Set<string>();
    const recordCleaned = (key: string): void => {
      if (seenCleaned.has(key)) return;
      seenCleaned.add(key);
      cleanedBlockerRefs.push(key);
    };

    const modified: TicketEntry[] = [];
    const updatedTickets = new Map<string, Ticket>();

    for (const entry of remaining) {
      const removedRefs: string[] = [];
      const blockedBy = entry.ticket.blockedBy.filter((ref) => {
        if (!deletedRefKeys.has(ref.toUpperCase())) return true;
        removedRefs.push(ref);
        return false;
      });
      const ticketAffected = removedRefs.length > 0;

      let tasksChanged = false;
      const tasks = entry.ticket.tasks.map((task) => {
        const taskRemoved: string[] = [];
        const taskBlockedBy = task.blockedBy.filter((ref) => {
          if (!deletedRefKeys.has(ref.toUpperCase())) return true;
          taskRemoved.push(ref);
          return false;
        });
        if (taskRemoved.length === 0) return task;
        tasksChanged = true;
        recordCleaned(task.taskKey);
        for (const ref of taskRemoved) removedRefs.push(ref);
        return { ...task, blockedBy: taskBlockedBy, updatedAt: now };
      });

      if (!ticketAffected && !tasksChanged) continue;
      if (ticketAffected) recordCleaned(entry.ticket.ticketKey);

      const nextTicket: Ticket = {
        ...entry.ticket,
        ...(ticketAffected ? { blockedBy } : {}),
        ...(tasksChanged ? { tasks } : {}),
        updatedAt: now,
      };
      const uniqueRemoved = [...new Set(removedRefs)];
      updatedTickets.set(nextTicket.id, nextTicket);
      modified.push({
        ticket: nextTicket,
        logs: [
          ...entry.logs,
          makeLog(
            nextTicket,
            actor,
            'system',
            'Removed blocker reference(s) to deleted key(s): ' + uniqueRemoved.join(', '),
            now,
          ),
        ],
        customSections: entry.customSections,
        ...(entry.nextTaskNumber !== undefined ? { nextTaskNumber: entry.nextTaskNumber } : {}),
      });
    }

    const after = remaining.map((entry) => updatedTickets.get(entry.ticket.id) ?? entry.ticket);
    const diff = diffProjectBlockerCascade(toBlockerInputs(before), toBlockerInputs(after));

    for (const entry of modified) await this.persistTicket(dir, entry);

    return {
      cleanedBlockerRefs,
      unblockedTickets: diff.unblockedTickets,
      unblockedTasks: diff.unblockedTasks,
      updatedTickets,
    };
  }

  private async persistSprint(dir: string, sprint: SprintNoteData): Promise<void> {
    await this.ctx().writeNote(sprintNotePath(dir, sprint.id), serializeSprintNote(sprint));
  }

  private async findTicketAcrossProjects(ref: string): Promise<ResolvedTicket> {
    const handles = await listProjectHandles(this.vaultPath);
    const upper = ref.trim().toUpperCase();
    for (const handle of handles) {
      const bundle = await this.loadBundle(handle);
      const entry = bundle.tickets.find((c) => c.ticket.id === ref || c.ticket.ticketKey.toUpperCase() === upper);
      if (entry) return { handle, bundle, entry };
    }
    throw new VaultStoreError('NOT_FOUND', 'Ticket not found: ' + ref);
  }

  /* ------------------------------- lifecycle ------------------------------ */

  async health(): Promise<VaultHealth> {
    return checkVaultHealth(this.vaultPath);
  }

  async ensureInitialized(): Promise<{ vaultPath: string; projectCount: number; overviewBaseWritten: boolean }> {
    await fs.mkdir(this.vaultPath, { recursive: true });
    const overviewPath = path.join(this.vaultPath, BOARD_OVERVIEW_BASE_FILENAME);
    const existing = await fs.readFile(overviewPath, 'utf8').catch(() => null);
    let overviewBaseWritten = false;
    if (existing === null) {
      await writeFileDirectWithRetry(overviewPath, renderVaultOverviewBase());
      overviewBaseWritten = true;
    }
    const handles = await listProjectHandles(this.vaultPath);
    return { vaultPath: this.vaultPath, projectCount: handles.length, overviewBaseWritten };
  }

  async listProjects(): Promise<Project[]> {
    const handles = await listProjectHandles(this.vaultPath);
    return handles.map((h) => toProjectShape(h.state));
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    const name = input.name?.trim();
    if (!name) throw new VaultStoreError('VALIDATION_ERROR', 'Project name is required');
    const slug = (input.slug?.trim() || slugifyProjectName(name)).toLowerCase();
    const keyPrefix = (input.keyPrefix?.trim() || 'VB').toUpperCase();

    return this.ctx().withLock(async () => {
      const handles = await listProjectHandles(this.vaultPath);
      if (handles.some((h) => normalizeTitleKey(h.state.name) === normalizeTitleKey(name))) {
        throw new VaultStoreError('CONFLICT', 'A project with this name already exists');
      }
      if (handles.some((h) => h.state.slug === slug)) {
        throw new VaultStoreError('CONFLICT', 'A project with this slug already exists');
      }

      const now = this.clock();
      const dir = path.join(this.vaultPath, slug);
      await fs.mkdir(path.join(dir, 'Tickets'), { recursive: true });
      await fs.mkdir(path.join(dir, 'Sprints'), { recursive: true });
      await fs.mkdir(path.join(dir, 'Attachments'), { recursive: true });

      const state: ProjectNoteData = {
        id: 'proj_' + randomUUID(),
        slug,
        name,
        keyPrefix,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.repoPath !== undefined ? { repoPath: input.repoPath } : {}),
        nextTicketNumber: 1,
        boardVersion: 0,
        createdAt: now,
        updatedAt: now,
      };

      await this.writeProjectState(dir, state);
      await writeFileDirectWithRetry(path.join(dir, BOARD_BASE_FILENAME), renderProjectBoardBase(state.name));

      return toProjectShape(state);
    });
  }

  /** Create an empty sprint. Handoff imports allocate their own sprint if none is supplied. */
  async createSprint(input: { projectId: string; name: string; goal?: string; status?: SprintStatus }): Promise<{ sprint: Sprint }> {
    const name = input.name?.trim();
    if (!name) throw new VaultStoreError('VALIDATION_ERROR', 'Sprint name is required');
    const status: SprintStatus = input.status ?? 'planned';
    if (!['planned', 'active', 'completed', 'archived'].includes(status)) {
      throw new VaultStoreError('VALIDATION_ERROR', 'Invalid sprint status: ' + status);
    }
    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const bundle = await this.loadBundle(handle);
      if (bundle.sprints.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new VaultStoreError('CONFLICT', 'A sprint with this name already exists: ' + name);
      }
      const now = this.clock();
      const maxOrder = bundle.sprints.reduce((max, s) => Math.max(max, s.orderIndex), 0);
      const sprint: SprintNoteData = {
        id: 'sprint_' + randomUUID(),
        projectId: handle.state.id,
        name,
        ...(input.goal !== undefined && input.goal.trim().length > 0 ? { goal: input.goal.trim().slice(0, 800) } : {}),
        status,
        orderIndex: maxOrder + 1,
        ...(status === 'active' ? { startedAt: now } : {}),
        ...(status === 'completed' ? { endedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await this.persistSprint(handle.dir, sprint);
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });
      return { sprint: toSprintShape(sprint) };
    });
  }

  /* --------------------------------- board -------------------------------- */

  async getBoard(args: { projectId: string; ifVersion?: number; includeLogs?: boolean }): Promise<GetBoardResult> {
    const handle = await this.resolveProject(args.projectId);
    const currentVersion = handle.state.boardVersion;
    if (args.ifVersion !== undefined && currentVersion === args.ifVersion) {
      return { unchanged: true, version: currentVersion };
    }

    const bundle = await this.loadBundle(handle);
    const hydrated = hydrateBlockerMeta(bundle.tickets.map((e) => e.ticket));
    const logs: TicketLog[] = args.includeLogs === false
      ? []
      : bundle.tickets
          .flatMap((e) => e.logs)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, BOARD_LOG_LIMIT);

    const conflicts = await findConflictFiles(this.vaultPath);

    return {
      project: toProjectShape(handle.state),
      sprints: bundle.sprints.map(toSprintShape),
      tickets: hydrated,
      logs,
      version: currentVersion,
      generatedAt: this.clock(),
      conflicts,
    };
  }

  /* --------------------------------- tasks -------------------------------- */

  async listTasks(args: ListTasksArgs): Promise<{ tasks: TaskSummary[] }> {
    let bundles: ProjectBundle[];
    if (args.projectId !== undefined) {
      const handle = await this.resolveProject(args.projectId);
      bundles = [await this.loadBundle(handle)];
    } else {
      const handles = await listProjectHandles(this.vaultPath);
      bundles = await Promise.all(handles.map((h) => this.loadBundle(h)));
    }

    const wantedKey = args.ticketKey?.trim().toUpperCase();
    const tasks: TaskSummary[] = [];

    for (const bundle of bundles) {
      const hydrated = hydrateBlockerMeta(bundle.tickets.map((e) => e.ticket));
      for (const ticket of hydrated) {
        if (wantedKey !== undefined && ticket.ticketKey.toUpperCase() !== wantedKey && ticket.id !== args.ticketKey) continue;
        if (args.sprintId !== undefined && ticket.sprintId !== args.sprintId) continue;
        if (args.status !== undefined && ticket.status !== args.status) continue;
        for (const task of ticket.tasks) {
          if (args.isDone !== undefined && task.isDone !== args.isDone) continue;
          tasks.push(toTaskSummary(ticket, task, {
            isBlocker: ticket.isBlocker,
            isBlocked: ticket.isBlocked,
            blocks: ticket.blocks,
          }));
        }
      }
    }

    const offset = args.offset ?? 0;
    const limit = args.limit ?? 50;
    return { tasks: tasks.slice(offset, offset + limit) };
  }

  async getTicketSpec(args: { ticketKey?: string; taskKey?: string }): Promise<TicketSpecResult> {
    const handles = await listProjectHandles(this.vaultPath);
    let resolved: ResolvedTicket | undefined;
    let targetTask: TicketTask | null = null;

    if (args.ticketKey !== undefined) {
      const upper = args.ticketKey.trim().toUpperCase();
      for (const handle of handles) {
        const bundle = await this.loadBundle(handle);
        const entry = bundle.tickets.find((c) => c.ticket.id === args.ticketKey || c.ticket.ticketKey.toUpperCase() === upper);
        if (entry) {
          resolved = { handle, bundle, entry };
          break;
        }
      }
      if (!resolved) throw new VaultStoreError('NOT_FOUND', 'Ticket not found: ' + args.ticketKey);
    }

    if (args.taskKey !== undefined) {
      const upper = args.taskKey.trim().toUpperCase();
      let hit: ResolvedTicket | undefined;
      let hitTask: TicketTask | undefined;
      for (const handle of handles) {
        const bundle = await this.loadBundle(handle);
        for (const entry of bundle.tickets) {
          const task = entry.ticket.tasks.find((t) => t.id === args.taskKey || t.taskKey.toUpperCase() === upper);
          if (task) {
            hit = { handle, bundle, entry };
            hitTask = task;
            break;
          }
        }
        if (hit) break;
      }
      if (!hit || !hitTask) throw new VaultStoreError('NOT_FOUND', 'Task not found: ' + args.taskKey);
      resolved = hit;
      targetTask = hitTask;
    }

    if (!resolved) throw new VaultStoreError('NOT_FOUND', 'Ticket not found');

    const ticket = resolved.entry.ticket;
    const allTickets = resolved.bundle.tickets.map((e) => e.ticket);
    const details = toBlockerDetailsMap(allTickets).get(ticket.ticketKey);
    const ticketLevelBlockers = details?.ticketLevelBlockers ?? [];
    const unresolvedTaskBlockers = details?.unresolvedTaskBlockers ?? {};

    const unresolvedBlockers = targetTask
      ? (unresolvedTaskBlockers[targetTask.taskKey] ?? [])
      : [...new Set([...ticketLevelBlockers, ...Object.values(unresolvedTaskBlockers).flat()])];
    const isBlocked = targetTask ? unresolvedBlockers.length > 0 : (details?.isBlocked ?? false);
    const canPullToChat = targetTask ? !isBlocked : (details?.canPullToChat ?? true);

    let sprintInvariantLine: string | undefined;
    if (ticket.sprintId) {
      const sprint = resolved.bundle.sprints.find((s) => s.id === ticket.sprintId);
      if (sprint) {
        const goalSuffix = sprint.goal && sprint.goal.trim().length > 0 ? ' — ' + sprint.goal.trim() : '';
        sprintInvariantLine = 'Sprint Invariants: ' + sprint.name + goalSuffix;
      }
    }

    const upstreamDeltas = targetTask ? collectUpstreamDeltas(allTickets, ticket, targetTask) : [];
    const prompt = formatHydratedTaskPrompt(
      ticket,
      targetTask,
      upstreamDeltas,
      sprintInvariantLine,
      canPullToChat ? [] : unresolvedBlockers,
    );

    return {
      prompt,
      structuredContent: {
        ticketKey: ticket.ticketKey,
        ...(targetTask ? { taskKey: targetTask.taskKey } : {}),
        isBlocked,
        canPullToChat,
        unresolvedBlockers,
        ticketLevelBlockers,
        unresolvedTaskBlockers,
      },
    };
  }

  /* ------------------------------- mutations ------------------------------ */

  async updateTask(args: UpdateTaskArgs, actor = 'agent'): Promise<UpdateTaskResult> {
    return this.ctx().withLock(async () => {
      let ticketRef = args.ticketKey;
      if (ticketRef === undefined && args.taskKey !== undefined) {
        const idx = args.taskKey.lastIndexOf('.T');
        ticketRef = idx === -1 ? args.taskKey : args.taskKey.slice(0, idx);
      }
      if (ticketRef === undefined) {
        throw new VaultStoreError('VALIDATION_ERROR', 'ticketKey or taskKey is required');
      }

      const resolved = await this.findTicketAcrossProjects(ticketRef);
      const { handle, bundle, entry } = resolved;
      const allTicketsBefore = bundle.tickets.map((e) => e.ticket);
      const ticket = entry.ticket;

      let task: TicketTask | undefined;
      if (args.taskKey !== undefined) {
        const upper = args.taskKey.trim().toUpperCase();
        task = ticket.tasks.find((t) => t.id === args.taskKey || t.taskKey.toUpperCase() === upper);
        if (!task) throw new VaultStoreError('NOT_FOUND', 'Task not found: ' + args.taskKey);
      }

      let nextStatus: TicketStatus | undefined;
      if (args.status !== undefined) {
        nextStatus = normalizeTicketStatus(args.status);
        if (!nextStatus) throw new VaultStoreError('INVALID_STATUS', 'Invalid status: ' + args.status);
      }

      if ((args.isDone !== undefined || args.handoffDelta !== undefined) && !task) {
        throw new VaultStoreError('VALIDATION_ERROR', 'taskKey is required when updating isDone or handoffDelta');
      }

      const verdictWritten =
        args.verifiedBy !== undefined || args.verifyVerdict !== undefined || args.verifyEvidence !== undefined;
      if (verdictWritten && !task) {
        throw new VaultStoreError('VALIDATION_ERROR', 'taskKey is required when recording a verify verdict');
      }

      if (args.sprintId) {
        if (!bundle.sprints.some((s) => s.id === args.sprintId)) {
          throw new VaultStoreError('INVALID_SPRINT', 'Sprint not found in project');
        }
      }

      const statusChanged = nextStatus !== undefined && nextStatus !== ticket.status;
      const isDoneChanged = Boolean(task && args.isDone !== undefined && args.isDone !== task.isDone);

      let nextClaimedBy: string | null | undefined;
      if (args.claimedBy !== undefined) nextClaimedBy = args.claimedBy;
      else if (args.claim !== undefined) nextClaimedBy = args.claim ? actor : null;

      const needsBlockerCheck =
        !args.forceOverride &&
        ((statusChanged && nextStatus !== undefined && BLOCKED_RESTRICTED_STATUSES.has(nextStatus)) ||
          (nextClaimedBy !== undefined && nextClaimedBy !== null && nextClaimedBy !== ticket.claimedBy) ||
          Boolean(task && args.isDone === true && !task.isDone) ||
          Boolean(task && (args.comment !== undefined || args.prUrl !== undefined || args.handoffDelta !== undefined)));

      if (needsBlockerCheck) {
        const details = toBlockerDetailsMap(allTicketsBefore).get(ticket.ticketKey);
        const unresolved = task
          ? (details?.unresolvedTaskBlockers[task.taskKey] ?? details?.ticketLevelBlockers ?? [])
          : (details?.ticketLevelBlockers ?? []);
        if (unresolved.length > 0) {
          throw new VaultStoreError(
            'UPSTREAM_BLOCKED',
            task
              ? 'Task ' + task.taskKey + ' is blocked by unresolved upstream dependencies'
              : 'Ticket is blocked by unresolved upstream dependencies',
            {
              ticketId: ticket.id,
              ticketKey: ticket.ticketKey,
              ...(task ? { taskId: task.id, taskKey: task.taskKey } : {}),
              unresolvedBlockerIds: unresolved,
              unresolvedBlockers: unresolved,
            },
          );
        }
      }

      const now = this.clock();
      const createdLogs: TicketLog[] = [];

      const nextTicket: Ticket = {
        ...ticket,
        ...(nextStatus !== undefined ? { status: nextStatus } : {}),
        ...(nextClaimedBy !== undefined ? { claimedBy: nextClaimedBy } : {}),
        ...(args.sprintId !== undefined ? { sprintId: args.sprintId } : {}),
        updatedAt: now,
      };

      let updatedTask: TicketTask | undefined;
      if (task && (args.isDone !== undefined || args.handoffDelta !== undefined || verdictWritten)) {
        const baseTask: TicketTask = {
          ...task,
          ...(args.handoffDelta !== undefined ? { handoffDelta: args.handoffDelta } : {}),
          ...(args.verifiedBy !== undefined ? { verifiedBy: args.verifiedBy } : {}),
          ...(args.verifyVerdict !== undefined ? { verifyVerdict: args.verifyVerdict } : {}),
          ...(args.verifyEvidence !== undefined ? { verifyEvidence: args.verifyEvidence } : {}),
          updatedAt: now,
        };
        if (args.isDone !== undefined) {
          baseTask.isDone = args.isDone;
          if (args.isDone) baseTask.completedAt = now;
          else delete (baseTask as { completedAt?: string }).completedAt;
        }
        // TICKETBO-4.T2: reopening a task clears a previously recorded
        // verification verdict, so the redo can be verified in a fresh round
        // instead of inheriting the stale verdict; explicit verdict arguments
        // in the same call still win.
        if (args.isDone === false && task.isDone === true && !verdictWritten) {
          delete baseTask.verifiedBy;
          delete baseTask.verifyVerdict;
          delete baseTask.verifyEvidence;
        }
        updatedTask = baseTask;
        nextTicket.tasks = nextTicket.tasks.map((t) => (t.id === task!.id ? baseTask : t));
      }

      if (nextStatus !== undefined && nextStatus !== ticket.status) {
        createdLogs.push(
          makeLog(nextTicket, actor, 'status_change', 'Moved ' + ticket.ticketKey + ' from ' + ticket.status + ' to ' + nextStatus, now, {
            ...(task ? { taskKey: task.taskKey } : {}),
            metadata: { from: ticket.status, to: nextStatus, forceOverride: args.forceOverride === true },
          }),
        );
      }
      if (nextClaimedBy !== undefined && nextClaimedBy !== ticket.claimedBy) {
        createdLogs.push(
          makeLog(
            nextTicket,
            actor,
            nextClaimedBy ? 'claim' : 'release',
            nextClaimedBy ? 'Claimed ' + ticket.ticketKey + ' by ' + nextClaimedBy : 'Released claim on ' + ticket.ticketKey,
            now,
            task ? { taskKey: task.taskKey } : {},
          ),
        );
      }
      if (updatedTask && args.isDone !== undefined && args.isDone !== task!.isDone) {
        createdLogs.push(
          makeLog(nextTicket, actor, 'task_toggle', (args.isDone ? 'Completed ' : 'Reopened ') + updatedTask.taskKey, now, {
            taskKey: updatedTask.taskKey,
          }),
        );
      }
      if (updatedTask && args.handoffDelta !== undefined && args.handoffDelta.trim() !== '') {
        createdLogs.push(
          makeLog(nextTicket, actor, 'handoff_delta', 'Saved handoff delta on ' + updatedTask.taskKey, now, {
            taskKey: updatedTask.taskKey,
          }),
        );
      }
      if (updatedTask && verdictWritten) {
        const messageParts = ['Verify: ' + updatedTask.taskKey];
        if (args.verifyVerdict !== undefined) messageParts.push(args.verifyVerdict);
        if (args.verifiedBy !== undefined) messageParts.push('by ' + args.verifiedBy);
        createdLogs.push(
          makeLog(nextTicket, actor, 'system', messageParts.join(' '), now, {
            taskKey: updatedTask.taskKey,
          }),
        );
      }
      if (args.comment !== undefined || args.prUrl !== undefined) {
        const message = args.comment ?? 'Linked PR: ' + args.prUrl;
        createdLogs.push(
          makeLog(nextTicket, actor, 'comment', message, now, {
            ...(task ? { taskKey: task.taskKey } : {}),
            ...(args.prUrl !== undefined ? { metadata: { prUrl: args.prUrl } } : {}),
          }),
        );
      }

      const nextEntry: TicketEntry = {
        ticket: nextTicket,
        logs: [...entry.logs, ...createdLogs],
        customSections: entry.customSections,
      };

      await this.persistTicket(handle.dir, nextEntry);

      const afterTickets = allTicketsBefore.map((t) => (t.id === nextTicket.id ? nextTicket : t));
      const diff = statusChanged || isDoneChanged
        ? diffProjectBlockerCascade(toBlockerInputs(allTicketsBefore), toBlockerInputs(afterTickets))
        : { affectedTicketKeys: [], unblockedTickets: [], unblockedTasks: [], reblockedTickets: [], reblockedTasks: [] };

      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return {
        updated: true as const,
        ticketKey: ticket.ticketKey,
        status: nextTicket.status,
        claimedBy: nextTicket.claimedBy ?? null,
        sprintId: nextTicket.sprintId ?? null,
        ...(updatedTask ? { taskKey: updatedTask.taskKey, isDone: updatedTask.isDone } : {}),
        logCount: createdLogs.length,
        unblockedTickets: diff.unblockedTickets,
        unblockedTasks: diff.unblockedTasks,
        reblockedTickets: diff.reblockedTickets,
        reblockedTasks: diff.reblockedTasks,
      };
    });
  }

  async addTask(
    input: { ticketKey: string; title: string },
    _actor = 'agent',
  ): Promise<{ created: true; ticketKey: string; task: TicketTask }> {
    const title = input.title.trim();
    if (!title) throw new VaultStoreError('VALIDATION_ERROR', 'Task title is required');

    return this.ctx().withLock(async () => {
      const resolved = await this.findTicketAcrossProjects(input.ticketKey);
      const { handle, entry } = resolved;
      const ticket = entry.ticket;

      let maxNum = 0;
      let maxOrder = -1;
      for (const task of ticket.tasks) {
        maxNum = Math.max(maxNum, parseTaskNumber(task.taskKey));
        maxOrder = Math.max(maxOrder, task.orderIndex);
      }
      const now = this.clock();
      const nextNum = Math.max(entry.nextTaskNumber ?? 1, maxNum + 1);
      const taskKey = TaskKeySchema.parse(ticket.ticketKey + '.T' + nextNum);
      const task: TicketTask = {
        id: ticket.id + '_task_' + taskKey,
        ticketId: ticket.id,
        taskKey,
        orderIndex: maxOrder + 1,
        title,
        isDone: false,
        blockedBy: [],
        createdAt: now,
        updatedAt: now,
      };

      await this.persistTicket(handle.dir, {
        ...entry,
        ticket: { ...ticket, tasks: [...ticket.tasks, task], updatedAt: now },
        nextTaskNumber: nextNum + 1,
      });
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return { created: true as const, ticketKey: ticket.ticketKey, task };
    });
  }

  async flagBlocker(input: FlagBlockerInput, actor = 'agent'): Promise<FlagBlockerResult> {
    return this.ctx().withLock(async () => {
      const target = await this.findTicketAcrossProjects(input.ticketKey);
      const blockerRef = input.blockedByTicketKey.trim();
      const blockerUpper = blockerRef.toUpperCase();
      const blocker = target.bundle.tickets.find(
        (e) => e.ticket.ticketKey.toUpperCase() === blockerUpper || e.ticket.id === blockerRef,
      );
      if (!blocker) {
        throw new VaultStoreError('NOT_FOUND', 'Blocker ticket not found: ' + input.blockedByTicketKey);
      }
      if (blocker.ticket.projectId !== target.entry.ticket.projectId) {
        throw new VaultStoreError('CROSS_PROJECT_DEPENDENCY', 'Blocker must belong to the same project');
      }

      const ticket = target.entry.ticket;
      const blockerKey = blocker.ticket.ticketKey;
      if (ticket.blockedBy.includes(blockerKey)) {
        return { linked: true, alreadyLinked: true, ticketKey: ticket.ticketKey, blockedByTicketKey: blockerKey };
      }

      const graph = new Map<string, string[]>();
      for (const e of target.bundle.tickets) graph.set(e.ticket.ticketKey, [...e.ticket.blockedBy]);
      if (wouldCreateDependencyCycle(graph, ticket.ticketKey, blockerKey)) {
        throw new VaultStoreError('CYCLE_DETECTED', 'Adding this dependency would create a cycle', {
          ticketId: ticket.id,
          blockedByTicketId: blocker.ticket.id,
        });
      }

      const now = this.clock();
      const dependencyId = 'dep_' + randomUUID();
      const message = input.reason
        ? 'Flagged blocker ' + blockerKey + ' on ' + ticket.ticketKey + ': ' + input.reason
        : 'Flagged blocker ' + blockerKey + ' on ' + ticket.ticketKey;

      const nextTicket: Ticket = { ...ticket, blockedBy: [...ticket.blockedBy, blockerKey], updatedAt: now };
      await this.persistTicket(target.handle.dir, {
        ticket: nextTicket,
        logs: [...target.entry.logs, makeLog(nextTicket, actor, 'system', message, now)],
        customSections: target.entry.customSections,
      });
      await this.writeProjectState(target.handle.dir, {
        ...target.handle.state,
        boardVersion: target.handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return { linked: true, alreadyLinked: false, dependencyId, ticketKey: ticket.ticketKey, blockedByTicketKey: blockerKey };
    });
  }

  async unflagBlocker(
    input: { ticketKey: string; blockedByTicketKey: string },
    actor = 'agent',
  ): Promise<{ unlinked: true; ticketKey: string; blockedByTicketKey: string }> {
    return this.ctx().withLock(async () => {
      const target = await this.findTicketAcrossProjects(input.ticketKey);
      const blockerRef = input.blockedByTicketKey.trim();
      const blockerUpper = blockerRef.toUpperCase();
      const blocker = target.bundle.tickets.find(
        (e) => e.ticket.ticketKey.toUpperCase() === blockerUpper || e.ticket.id === blockerRef,
      );
      if (!blocker) {
        throw new VaultStoreError('NOT_FOUND', 'Blocker ticket not found: ' + input.blockedByTicketKey);
      }
      const ticket = target.entry.ticket;
      const blockerKey = blocker.ticket.ticketKey;
      if (!ticket.blockedBy.includes(blockerKey)) {
        throw new VaultStoreError('NOT_FOUND', 'Dependency link not found');
      }

      const now = this.clock();
      const nextTicket: Ticket = {
        ...ticket,
        blockedBy: ticket.blockedBy.filter((ref) => ref !== blockerKey),
        updatedAt: now,
      };
      await this.persistTicket(target.handle.dir, {
        ticket: nextTicket,
        logs: [
          ...target.entry.logs,
          makeLog(nextTicket, actor, 'system', 'Unlinked blocker ' + blockerKey + ' from ' + ticket.ticketKey, now),
        ],
        customSections: target.entry.customSections,
      });
      await this.writeProjectState(target.handle.dir, {
        ...target.handle.state,
        boardVersion: target.handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return { unlinked: true, ticketKey: ticket.ticketKey, blockedByTicketKey: blockerKey };
    });
  }

  async deleteTicket(input: DeleteTicketInput, actor = 'agent'): Promise<DeleteTicketResult> {
    const ref = input.ticketKey.trim();
    if (!ref) throw new VaultStoreError('VALIDATION_ERROR', 'ticketKey is required');

    return this.ctx().withLock(async () => {
      const resolved = await this.findTicketAcrossProjects(ref);
      const { handle, bundle, entry } = resolved;
      const ticket = entry.ticket;

      const deletedRefKeys = [ticket.ticketKey, ...ticket.tasks.map((t) => t.taskKey)];
      const deletedSet = new Set(deletedRefKeys.map((key) => key.toUpperCase()));
      const remaining = bundle.tickets.filter((e) => e.ticket.id !== ticket.id);

      const hasDownstreamRefs = remaining.some(
        (e) =>
          e.ticket.blockedBy.some((dep) => deletedSet.has(dep.toUpperCase())) ||
          e.ticket.tasks.some((task) => task.blockedBy.some((dep) => deletedSet.has(dep.toUpperCase()))),
      );

      const requiresConfirmation =
        ticket.tasks.length > 0 ||
        ticket.status === 'in_progress' ||
        ticket.status === 'done' ||
        hasDownstreamRefs;

      if (requiresConfirmation) {
        const confirm = (input.confirmTicketKey ?? '').trim().toUpperCase();
        if (confirm !== ticket.ticketKey.toUpperCase()) {
          throw new VaultStoreError(
            'CONFIRM_KEY_MISMATCH',
            'Confirmation ticket key does not match ' + ticket.ticketKey,
            { ticketKey: ticket.ticketKey, requiresConfirmation: true },
          );
        }
      }

      const now = this.clock();
      const cleanup = await this.cleanDeletedBlockerRefs(handle.dir, remaining, deletedSet, now, actor);

      await removeVaultNote(
        this.vaultPath,
        this.backupsDir,
        ticketNotePath(handle.dir, ticket.ticketKey),
      );

      await this.writeProjectState(handle.dir, {
        ...handle.state,
        nextTicketNumber: Math.max(
          handle.state.nextTicketNumber,
          parseTicketNumber(ticket.ticketKey, handle.state.keyPrefix) + 1,
        ),
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return {
        deleted: true as const,
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        deletedTaskCount: ticket.tasks.length,
        cleanedBlockerRefs: cleanup.cleanedBlockerRefs,
        unblockedTickets: cleanup.unblockedTickets,
        unblockedTasks: cleanup.unblockedTasks,
      };
    });
  }

  async deleteTask(input: DeleteTaskInput, actor = 'agent'): Promise<DeleteTaskResult> {
    const taskRef = input.taskKey.trim();
    if (!taskRef) throw new VaultStoreError('VALIDATION_ERROR', 'taskKey is required');

    return this.ctx().withLock(async () => {
      const upper = taskRef.toUpperCase();
      const handles = await listProjectHandles(this.vaultPath);
      let resolved: ResolvedTicket | undefined;
      let targetTask: TicketTask | undefined;

      for (const handle of handles) {
        const bundle = await this.loadBundle(handle);
        for (const entry of bundle.tickets) {
          const task = entry.ticket.tasks.find(
            (t) => t.id === taskRef || t.taskKey.toUpperCase() === upper,
          );
          if (task) {
            resolved = { handle, bundle, entry };
            targetTask = task;
            break;
          }
        }
        if (resolved) break;
      }

      if (!resolved || !targetTask) {
        throw new VaultStoreError('NOT_FOUND', 'Task not found: ' + taskRef);
      }

      const { handle, bundle, entry } = resolved;
      const task = targetTask;
      const ticket = entry.ticket;

      if (input.ticketKey !== undefined) {
        const wanted = input.ticketKey.trim();
        const matches = ticket.ticketKey.toUpperCase() === wanted.toUpperCase() || ticket.id === wanted;
        if (!matches) {
          throw new VaultStoreError(
            'NOT_FOUND',
            'Task ' + task.taskKey + ' does not belong to ticket ' + wanted,
          );
        }
      }

      const before = bundle.tickets.map((e) => e.ticket);
      const now = this.clock();
      const deletedUpper = task.taskKey.toUpperCase();

      let maxNum = 0;
      for (const candidate of ticket.tasks) {
        maxNum = Math.max(maxNum, parseTaskNumber(candidate.taskKey));
      }
      const nextTaskNumber = Math.max(entry.nextTaskNumber ?? 1, maxNum + 1);

      const cleanedBlockerRefs: string[] = [];
      const recordCleaned = (key: string): void => {
        if (!cleanedBlockerRefs.includes(key)) cleanedBlockerRefs.push(key);
      };

      const remainingTasks = ticket.tasks
        .filter((t) => t.id !== task.id)
        .map((t) => {
          const blockedBy = t.blockedBy.filter((dep) => dep.toUpperCase() !== deletedUpper);
          if (blockedBy.length === t.blockedBy.length) return t;
          recordCleaned(t.taskKey);
          return { ...t, blockedBy, updatedAt: now };
        });

      const parentBlockedBy = ticket.blockedBy.filter((dep) => dep.toUpperCase() !== deletedUpper);
      const parentBlockedByChanged = parentBlockedBy.length !== ticket.blockedBy.length;
      if (parentBlockedByChanged) recordCleaned(ticket.ticketKey);

      const nextTicket: Ticket = {
        ...ticket,
        ...(parentBlockedByChanged ? { blockedBy: parentBlockedBy } : {}),
        tasks: remainingTasks,
        updatedAt: now,
      };

      const otherEntries = bundle.tickets.filter((e) => e.ticket.id !== ticket.id);
      const cleanup = await this.cleanDeletedBlockerRefs(
        handle.dir,
        otherEntries,
        new Set([deletedUpper]),
        now,
        actor,
      );
      for (const key of cleanup.cleanedBlockerRefs) recordCleaned(key);

      await this.persistTicket(handle.dir, {
        ticket: nextTicket,
        logs: [
          ...entry.logs,
          makeLog(nextTicket, actor, 'system', 'Deleted task ' + task.taskKey + ': ' + task.title, now, {
            taskKey: task.taskKey,
          }),
        ],
        customSections: entry.customSections,
        nextTaskNumber,
      });

      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      const after = bundle.tickets.map((e) => {
        if (e.ticket.id === ticket.id) return nextTicket;
        return cleanup.updatedTickets.get(e.ticket.id) ?? e.ticket;
      });
      const diff = diffProjectBlockerCascade(toBlockerInputs(before), toBlockerInputs(after));

      return {
        deleted: true as const,
        ticketKey: ticket.ticketKey,
        taskId: task.id,
        taskKey: task.taskKey,
        remainingTaskCount: remainingTasks.length,
        cleanedBlockerRefs,
        unblockedTickets: diff.unblockedTickets,
        unblockedTasks: diff.unblockedTasks.filter((key) => key.toUpperCase() !== deletedUpper),
      };
    });
  }

  async completeSprint(
    input: { projectId: string; sprintId?: string },
    _actor = 'agent',
  ): Promise<{ completedSprint: Sprint }> {
    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const bundle = await this.loadBundle(handle);

      const sprint = input.sprintId
        ? bundle.sprints.find((s) => s.id === input.sprintId)
        : [...bundle.sprints]
            .filter((s) => s.status === 'active')
            .sort((a, b) => b.orderIndex - a.orderIndex)[0];
      if (!sprint) throw new VaultStoreError('NOT_FOUND', 'Sprint not found');
      if (sprint.status === 'completed' || sprint.status === 'archived') {
        throw new VaultStoreError('SPRINT_ALREADY_COMPLETED', 'Sprint already ' + sprint.status);
      }

      const now = this.clock();
      const completed: SprintNoteData = { ...sprint, status: 'completed', endedAt: now, updatedAt: now };
      await this.persistSprint(handle.dir, completed);
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      return { completedSprint: toSprintShape(completed) };
    });
  }

  async deleteSprint(input: {
    projectId: string;
    sprintId: string;
    ticketAction?: SprintDeleteTicketAction;
    confirmName?: string;
  }): Promise<DeleteSprintResult> {
    const ticketAction: SprintDeleteTicketAction = input.ticketAction ?? 'none';

    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const bundle = await this.loadBundle(handle);
      const sprint = bundle.sprints.find((s) => s.id === input.sprintId);
      if (!sprint) throw new VaultStoreError('NOT_FOUND', 'Sprint not found');

      const assigned = bundle.tickets.filter((e) => e.ticket.sprintId === input.sprintId);
      const assignedIds = assigned.map((e) => e.ticket.id);
      let deletedTicketIds: string[] = [];
      let unassignedTicketIds: string[] = [];
      const now = this.clock();

      if (ticketAction === 'none') {
        if (assigned.length > 0) {
          throw new VaultStoreError('SPRINT_NOT_EMPTY', 'Cannot delete sprint with assigned tickets');
        }
      } else if (ticketAction === 'move_to_backlog') {
        for (const entry of assigned) {
          await this.persistTicket(handle.dir, {
            ...entry,
            ticket: { ...entry.ticket, sprintId: null, updatedAt: now },
          });
        }
        unassignedTicketIds = assignedIds;
      } else if (ticketAction === 'delete_tickets') {
        const normalizedConfirm = (input.confirmName ?? '').trim().toLowerCase();
        if (!normalizedConfirm || normalizedConfirm !== sprint.name.trim().toLowerCase()) {
          throw new VaultStoreError('CONFIRM_NAME_MISMATCH', 'Confirmation name does not match sprint name');
        }
        for (const entry of assigned) {
          await removeVaultNote(
            this.vaultPath,
            this.backupsDir,
            ticketNotePath(handle.dir, entry.ticket.ticketKey),
          );
        }
        deletedTicketIds = assignedIds;

        // Tickets in other sprints may still reference the deleted keys as blockers.
        const deletedKeys = new Set<string>();
        for (const entry of assigned) {
          deletedKeys.add(entry.ticket.ticketKey.toUpperCase());
          for (const task of entry.ticket.tasks) deletedKeys.add(task.taskKey.toUpperCase());
        }
        const remaining = bundle.tickets.filter((e) => e.ticket.sprintId !== input.sprintId);
        await this.cleanDeletedBlockerRefs(handle.dir, remaining, deletedKeys, now, 'system');
      }

      await removeVaultNote(this.vaultPath, this.backupsDir, sprintNotePath(handle.dir, input.sprintId));
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });

      const affectedTicketCount =
        ticketAction === 'delete_tickets'
          ? deletedTicketIds.length
          : ticketAction === 'move_to_backlog'
            ? unassignedTicketIds.length
            : 0;

      return {
        deleted: true,
        sprintId: input.sprintId,
        ticketAction,
        affectedTicketCount,
        deletedTicketIds,
        unassignedTicketIds,
      };
    });
  }

  async renameSprint(input: { projectId: string; sprintId: string; name: string }): Promise<{ sprint: Sprint }> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new VaultStoreError('VALIDATION_ERROR', 'Sprint name is required');

    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const bundle = await this.loadBundle(handle);
      const sprint = bundle.sprints.find((s) => s.id === input.sprintId);
      if (!sprint) throw new VaultStoreError('NOT_FOUND', 'Sprint not found');

      const duplicate = bundle.sprints.find(
        (s) => s.id !== sprint.id && s.name.trim().toLowerCase() === trimmed.toLowerCase(),
      );
      if (duplicate) {
        throw new VaultStoreError('CONFLICT', 'A sprint with this name already exists in the project');
      }

      const now = this.clock();
      const updated: SprintNoteData = { ...sprint, name: trimmed, updatedAt: now };
      await this.persistSprint(handle.dir, updated);
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });
      return { sprint: toSprintShape(updated) };
    });
  }

  async renameProject(input: { projectId: string; name: string }): Promise<{ project: Project }> {
    const trimmed = input.name.trim();
    if (!trimmed) throw new VaultStoreError('VALIDATION_ERROR', 'Project name is required');

    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const handles = await listProjectHandles(this.vaultPath);
      const duplicate = handles.find(
        (h) => h.state.id !== handle.state.id && normalizeTitleKey(h.state.name) === normalizeTitleKey(trimmed),
      );
      if (duplicate) {
        throw new VaultStoreError('CONFLICT', 'A project with this name already exists');
      }

      const now = this.clock();
      const nextState: ProjectNoteData = { ...handle.state, name: trimmed, updatedAt: now };
      await this.writeProjectState(handle.dir, nextState);
      await this.writeProjectState(handle.dir, {
        ...nextState,
        boardVersion: handle.state.boardVersion + 1,
      });
      return { project: toProjectShape({ ...nextState, boardVersion: handle.state.boardVersion + 1 }) };
    });
  }

  /** Delete an entire project folder after the caller confirms its exact name. */
  async deleteProject(input: { projectId: string; confirmName?: string }): Promise<DeleteProjectResult> {
    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(input.projectId);
      const expected = handle.state.name.trim().toLowerCase();
      const confirmed = typeof input.confirmName === 'string' ? input.confirmName.trim().toLowerCase() : '';
      if (confirmed === '' || confirmed !== expected) {
        throw new VaultStoreError('CONFIRM_NAME_MISMATCH', 'Confirmation name does not match project name');
      }

      const root = path.resolve(this.vaultPath);
      const projectDir = path.resolve(handle.dir);
      const relative = path.relative(root, projectDir);
      if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new VaultStoreError('VALIDATION_ERROR', 'Cannot delete a project stored at the vault root');
      }

      const bundle = await this.loadBundle(handle);
      let deletedAttachments = 0;
      try {
        const entries = await fs.readdir(attachmentsDir(handle.dir), { withFileTypes: true });
        deletedAttachments = entries.filter((entry) => entry.isFile() && entry.name !== '.keep').length;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      }

      await removeVaultTree(this.vaultPath, this.backupsDir, handle.dir);
      return {
        deleted: true,
        projectId: handle.state.id,
        projectName: handle.state.name,
        slug: handle.state.slug,
        deletedSprints: bundle.sprints.length,
        deletedTickets: bundle.tickets.length,
        deletedAttachments,
      };
    });
  }

  /** Record a task completed outside DSH (for example by checking it off in Obsidian). */
  async recordExternalTaskCompletion(input: { ticketKey: string; taskKey: string; source?: string }): Promise<{ logged: true; ticketKey: string; taskKey: string }> {
    return this.ctx().withLock(async () => {
      const resolved = await this.findTicketAcrossProjects(input.ticketKey);
      const { handle, entry } = resolved;
      const wanted = input.taskKey.trim().toUpperCase();
      const task = entry.ticket.tasks.find((t) => t.id === input.taskKey || t.taskKey.toUpperCase() === wanted);
      if (!task) throw new VaultStoreError('NOT_FOUND', 'Task not found: ' + input.taskKey);
      const now = this.clock();
      const source = input.source?.trim() || 'Obsidian';
      const log = makeLog(entry.ticket, 'human', 'task_toggle', 'Completed ' + task.taskKey + ' in ' + source, now, { taskKey: task.taskKey });
      await this.persistTicket(handle.dir, { ...entry, logs: [...entry.logs, log] });
      await this.writeProjectState(handle.dir, {
        ...handle.state,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      });
      return { logged: true as const, ticketKey: entry.ticket.ticketKey, taskKey: task.taskKey };
    });
  }

  /* ------------------------------ handoff import ------------------------ */

  async importHandoff(args: ImportHandoffArgs, actor = 'system'): Promise<ImportHandoffResult> {
    const targetStatusInput = args.targetStatus ?? 'Backlog';
    const normalizedTargetStatus = normalizeTicketStatus(targetStatusInput);
    if (!normalizedTargetStatus) {
      throw new VaultStoreError('INVALID_STATUS', 'Invalid targetStatus: ' + targetStatusInput);
    }

    const upsertEnabled = args.upsert ?? true;
    const source: TicketSource = args.source ?? 'handoff_paste';
    const explicitHarness = args.harness?.trim();
    const sourceHarness = explicitHarness
      ? explicitHarness
      : source === 'mcp' && actor.startsWith('agent:')
        ? actor.slice('agent:'.length).trim() || null
        : null;

    return this.ctx().withLock(async () => {
      const handle = await this.resolveProject(args.projectId);
      const bundle = await this.loadBundle(handle);
      const now = this.clock();

      const parsedTickets = parseHandoffMarkdown(args.markdown, { keyPrefix: handle.state.keyPrefix });
      if (parsedTickets.length === 0) {
        throw new VaultStoreError('EMPTY_HANDOFF', 'No handoff tickets found in markdown');
      }
      for (const parsed of parsedTickets) {
        if (!parsed.title.trim()) {
          throw new VaultStoreError('VALIDATION_ERROR', 'Handoff ticket title cannot be empty');
        }
      }

      // ---- sprint resolution / allocation ----
      const sprintState = this.resolveOrAllocateSprint(
        handle,
        bundle.sprints,
        parsedTickets,
        args,
        now,
      );
      const sprintId = sprintState.sprint ? sprintState.sprint.id : null;

      // ---- index existing tickets ----
      const entriesByKey = new Map<string, TicketEntry>();
      const entriesByTitleInSprint = new Map<string, TicketEntry>();
      let maxTicketNumber = 0;

      for (const entry of bundle.tickets) {
        entriesByKey.set(entry.ticket.ticketKey.toUpperCase(), entry);
        maxTicketNumber = Math.max(
          maxTicketNumber,
          parseTicketNumber(entry.ticket.ticketKey, handle.state.keyPrefix),
        );
        if (entry.ticket.sprintId === sprintId) {
          const norm = normalizeTitleKey(entry.ticket.title);
          if (!entriesByTitleInSprint.has(norm)) entriesByTitleInSprint.set(norm, entry);
        }
      }

      // Self-healing ticket numbering: never trust a rolled-back counter.
      let nextTicketNumber = Math.max(handle.state.nextTicketNumber, maxTicketNumber + 1);
      let ticketNumberChanged = false;

      const positionByStatus = new Map<TicketStatus, number>();
      for (const entry of bundle.tickets) {
        const cur = positionByStatus.get(entry.ticket.status) ?? 0;
        positionByStatus.set(entry.ticket.status, Math.max(cur, entry.ticket.position + 1));
      }
      const allocatePosition = (status: TicketStatus): number => {
        const pos = positionByStatus.get(status) ?? 0;
        positionByStatus.set(status, pos + 1);
        return pos;
      };

      const nextEntries: TicketEntry[] = [];
      const results: Array<{ action: 'created' | 'upserted'; ticket: Ticket }> = [];
      const localRefMap = new Map<string, string>();
      const pass2: Array<{ ticket: Ticket; parsed: ParsedHandoffTicket; localIndex: number }> = [];

      for (const parsed of parsedTickets) {
        const normTitle = normalizeTitleKey(parsed.title);
        const existing = upsertEnabled ? entriesByTitleInSprint.get(normTitle) : undefined;

        if (existing) {
          const existingTicket = existing.ticket;
          const readyTarget = args.targetStatus !== undefined && normalizedTargetStatus === 'ready';
          // Tickets already ready or beyond are never demoted (TICKETBO-2 contract):
          // a ready import keeps their existing status. Other imports apply as before.
          const nextStatus: TicketStatus = args.targetStatus !== undefined
            ? (readyTarget && existingTicket.status !== 'backlog' ? existingTicket.status : normalizedTargetStatus)
            : existingTicket.status;

          // Definition-of-ready gate (TICKETBO-2.T2): an import that would place a
          // backlog ticket into ready keeps it in backlog when the incoming ticket
          // lacks verify/contracts, and logs why. The log names the same missing
          // fields the engine updateTicket VALIDATION_ERROR uses.
          const upsertDorMissing = readyTarget && existingTicket.status === 'backlog'
            ? missingDefinitionOfReadyFields({ type: parsed.type, contracts: parsed.contracts, verify: parsed.verify })
            : [];

          const updatedTasks = this.mergeHandoffTasks(existingTicket, parsed.tasks, now);
          const nextTicket: Ticket = {
            ...existingTicket,
            title: parsed.title.trim(),
            type: parsed.type,
            priority: parsed.priority,
            status: upsertDorMissing.length > 0 ? 'backlog' : nextStatus,
            source,
            sourceHarness: sourceHarness ?? null,
            files: parsed.files,
            ...(parsed.context !== undefined ? { context: parsed.context } : {}),
            contracts: parsed.contracts,
            ...(parsed.precheck !== undefined ? { precheck: parsed.precheck } : { precheck: undefined }),
            ...(parsed.verify !== undefined ? { verify: parsed.verify } : { verify: undefined }),
            ...(parsed.guard !== undefined ? { guard: parsed.guard } : { guard: undefined }),
            tasks: updatedTasks,
            updatedAt: now,
          };

          const mutated = JSON.stringify({
            title: nextTicket.title,
            type: nextTicket.type,
            priority: nextTicket.priority,
            status: nextTicket.status,
            files: nextTicket.files,
            context: nextTicket.context ?? '',
            contracts: nextTicket.contracts,
            tasks: nextTicket.tasks,
          }) !== JSON.stringify({
            title: existingTicket.title,
            type: existingTicket.type,
            priority: existingTicket.priority,
            status: existingTicket.status,
            files: existingTicket.files,
            contracts: existingTicket.contracts,
            tasks: existingTicket.tasks,
          });

          const logs = [
            ...(mutated
              ? [
                  ...existing.logs,
                  makeLog(nextTicket, actor, 'system', 'Upserted ticket ' + nextTicket.ticketKey + ' via handoff import', now),
                ]
              : existing.logs),
            ...(upsertDorMissing.length > 0
              ? [makeLog(nextTicket, actor, 'system', 'DoR gate: missing ' + upsertDorMissing.join(' and '), now)]
              : []),
          ];

          nextEntries.push({ ticket: nextTicket, logs, customSections: existing.customSections });
          this.registerLocalRef(localRefMap, parsed.ticketKey, nextTicket.ticketKey, handle.state.keyPrefix);
          localRefMap.set(nextTicket.ticketKey.toUpperCase(), nextTicket.ticketKey);
          pass2.push({ ticket: nextTicket, parsed, localIndex: nextEntries.length - 1 });
          results.push({ action: 'upserted', ticket: nextTicket });
          continue;
        }

        const ticketKey = handle.state.keyPrefix + '-' + nextTicketNumber;
        nextTicketNumber += 1;
        ticketNumberChanged = true;

        const requestedStatus: TicketStatus = args.targetStatus !== undefined ? normalizedTargetStatus : parsed.status;
        // Definition-of-ready gate (TICKETBO-2.T2): a ready import of a non-DoR
        // ticket lands in backlog instead, with a system log naming the missing
        // fields (same names as the engine updateTicket gate).
        const createDorMissing = requestedStatus === 'ready'
          ? missingDefinitionOfReadyFields(parsed)
          : [];
        const status: TicketStatus = createDorMissing.length > 0 ? 'backlog' : requestedStatus;
        const position = allocatePosition(status);
        const ticketId = 'tkt_' + randomUUID();

        const tasks: TicketTask[] = parsed.tasks.map((parsedTask, orderIndex) => {
          const taskKey = TicketKeyFor(ticketKey, orderIndex + 1);
          return {
            id: ticketId + '_task_' + taskKey,
            ticketId,
            taskKey,
            orderIndex,
            title: parsedTask.title,
            isDone: parsedTask.isDone,
            blockedBy: [...parsedTask.blockedBy],
            ...(parsedTask.verify !== undefined ? { verify: parsedTask.verify } : {}),
            ...(parsedTask.handoffDelta !== undefined ? { handoffDelta: parsedTask.handoffDelta } : {}),
            ...(parsedTask.isDone ? { completedAt: now } : {}),
            createdAt: now,
            updatedAt: now,
          };
        });

        const ticket: Ticket = {
          id: ticketId,
          projectId: handle.state.id,
          sprintId,
          ticketKey,
          title: parsed.title.trim(),
          type: parsed.type,
          priority: parsed.priority,
          status,
          position,
          claimedBy: null,
          source,
          sourceHarness: sourceHarness ?? null,
          blockedBy: [],
          externalBlockers: [],
          blocks: [],
          isBlocker: false,
          isBlocked: false,
          files: parsed.files,
          ...(parsed.context !== undefined ? { context: parsed.context } : {}),
          ...(parsed.precheck !== undefined ? { precheck: parsed.precheck } : {}),
          contracts: parsed.contracts,
          ...(parsed.verify !== undefined ? { verify: parsed.verify } : {}),
          ...(parsed.guard !== undefined ? { guard: parsed.guard } : {}),
          tasks,
          createdAt: now,
          updatedAt: now,
        };

        const entry: TicketEntry = {
          ticket,
          logs: [
            makeLog(ticket, actor, 'system', 'Created ticket ' + ticketKey + ' via handoff import', now),
            ...(createDorMissing.length > 0
              ? [makeLog(ticket, actor, 'system', 'DoR gate: missing ' + createDorMissing.join(' and '), now)]
              : []),
          ],
          customSections: [],
        };

        nextEntries.push(entry);
        entriesByKey.set(ticketKey.toUpperCase(), entry);
        if (upsertEnabled) entriesByTitleInSprint.set(normTitle, entry);
        this.registerLocalRef(localRefMap, parsed.ticketKey, ticketKey, handle.state.keyPrefix);
        localRefMap.set(ticketKey.toUpperCase(), ticketKey);
        pass2.push({ ticket, parsed, localIndex: nextEntries.length - 1 });
        results.push({ action: 'created', ticket });
      }

      // ---- pass 2: blocker resolution with cycle guard + external blockers ----
      const graph = new Map<string, string[]>();
      for (const entry of bundle.tickets) graph.set(entry.ticket.ticketKey, [...entry.ticket.blockedBy]);
      for (const entry of nextEntries) {
        if (!graph.has(entry.ticket.ticketKey)) graph.set(entry.ticket.ticketKey, []);
      }

      for (const { ticket, parsed, localIndex } of pass2) {
        const blockedBy: string[] = [];
        const external: string[] = [];
        const seenExternal = new Set<string>();

        for (const rawRef of parsed.blockedBy) {
          const ref = rawRef.trim();
          if (!ref) continue;
          const upper = ref.toUpperCase();
          const candidateKey = localRefMap.get(upper) ??
            (entriesByKey.get(upper)?.ticket.ticketKey ?? undefined);

          if (candidateKey) {
            if (candidateKey.toUpperCase() === ticket.ticketKey.toUpperCase()) continue;
            if (blockedBy.includes(candidateKey)) continue;
            if (wouldCreateDependencyCycle(graph, ticket.ticketKey, candidateKey)) continue;
            blockedBy.push(candidateKey);
            const list = graph.get(ticket.ticketKey) ?? [];
            list.push(candidateKey);
            graph.set(ticket.ticketKey, list);
          } else if (!seenExternal.has(ref)) {
            seenExternal.add(ref);
            external.push(ref);
          }
        }

        const updated: Ticket = { ...ticket, blockedBy, externalBlockers: external };
        const entry = nextEntries[localIndex];
        if (entry) {
          entry.ticket = updated;
          const resultIdx = results.findIndex((r) => r.ticket.id === updated.id);
          if (resultIdx !== -1) results[resultIdx] = { ...results[resultIdx]!, ticket: updated };
        }
      }

      // ---- persist everything ----
      for (const entry of nextEntries) {
        await this.persistTicket(handle.dir, entry);
      }

      if (sprintState.sprintChanged && sprintState.sprint) {
        await this.persistSprint(handle.dir, sprintState.sprint);
      }

      const nextProjectState: ProjectNoteData = {
        ...handle.state,
        nextTicketNumber,
        boardVersion: handle.state.boardVersion + 1,
        updatedAt: now,
      };
      await this.writeProjectState(handle.dir, nextProjectState);

      return {
        projectId: handle.state.id,
        project: toProjectShape(nextProjectState),
        sprintId,
        sprint: sprintState.sprint ? toSprintShape(sprintState.sprint) : null,
        sprintChanged: sprintState.sprintChanged,
        results,
      };
    });
  }

  /* ------------------------- handoff import helpers --------------------- */

  private registerLocalRef(map: Map<string, string>, parsedKey: string, allocatedKey: string, keyPrefix: string): void {
    map.set(parsedKey.toUpperCase(), allocatedKey);
    const num = parseTicketNumber(parsedKey, keyPrefix) || parseShortTicketNumber(parsedKey);
    if (num > 0) {
      map.set('T' + num, allocatedKey);
      map.set('TICKET ' + num, allocatedKey);
    }
  }

  private mergeHandoffTasks(
    existingTicket: Ticket,
    parsedTasks: readonly ParsedHandoffTask[],
    now: string,
  ): TicketTask[] {
    const existing = [...existingTicket.tasks].sort((a, b) => a.orderIndex - b.orderIndex);
    const matched = new Set<string>();
    let maxTaskNum = 0;
    for (const task of existing) maxTaskNum = Math.max(maxTaskNum, parseTaskNumber(task.taskKey));

    const result: TicketTask[] = [];
    for (let orderIndex = 0; orderIndex < parsedTasks.length; orderIndex++) {
      const parsedTask = parsedTasks[orderIndex]!;
      const byKey = existing.find((t) => !matched.has(t.id) && t.taskKey === parsedTask.taskKey);
      const byTitle = byKey ?? existing.find(
        (t) => !matched.has(t.id) && normalizeTitleKey(t.title) === normalizeTitleKey(parsedTask.title),
      );

      if (byTitle) {
        matched.add(byTitle.id);
        const preservedDone = byTitle.isDone || parsedTask.isDone;
        const preservedCompletedAt =
          byTitle.isDone ? byTitle.completedAt : parsedTask.isDone ? now : undefined;
        const hasSavedDelta = byTitle.handoffDelta !== undefined && byTitle.handoffDelta.trim().length > 0;
        const preservedDelta = hasSavedDelta ? byTitle.handoffDelta : parsedTask.handoffDelta;

        const nextTask: TicketTask = {
          ...byTitle,
          orderIndex,
          title: parsedTask.title,
          isDone: preservedDone,
          blockedBy: [...parsedTask.blockedBy],
          ...(preservedDelta !== undefined ? { handoffDelta: preservedDelta } : {}),
          ...(preservedCompletedAt !== undefined ? { completedAt: preservedCompletedAt } : {}),
          updatedAt: now,
        };
        if (parsedTask.verify !== undefined) nextTask.verify = parsedTask.verify;
        else delete nextTask.verify;
        result.push(nextTask);
        continue;
      }

      maxTaskNum += 1;
      const taskKey = TaskKeySchema.parse(existingTicket.ticketKey + '.T' + maxTaskNum);
      result.push({
        id: existingTicket.id + '_task_' + taskKey + '_' + randomUUID().slice(0, 8),
        ticketId: existingTicket.id,
        taskKey,
        orderIndex,
        title: parsedTask.title,
        isDone: parsedTask.isDone,
        blockedBy: [...parsedTask.blockedBy],
        ...(parsedTask.verify !== undefined ? { verify: parsedTask.verify } : {}),
        ...(parsedTask.handoffDelta !== undefined ? { handoffDelta: parsedTask.handoffDelta } : {}),
        ...(parsedTask.isDone ? { completedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }

    // Preserve unmatched existing tasks that are done or have saved handoff deltas.
    let tail = parsedTasks.length;
    for (const oldTask of existing) {
      if (matched.has(oldTask.id)) continue;
      const hasDelta = oldTask.handoffDelta !== undefined && oldTask.handoffDelta.trim().length > 0;
      if (oldTask.isDone || hasDelta) {
        result.push({ ...oldTask, orderIndex: tail++, updatedAt: now });
      }
    }

    return result;
  }

  private resolveOrAllocateSprint(
    handle: ProjectHandle,
    sprints: readonly SprintNoteData[],
    parsedTickets: readonly ParsedHandoffTicket[],
    args: ImportHandoffArgs,
    now: string,
  ): { sprint: SprintNoteData | null; sprintChanged: boolean } {
    if (args.sprintId !== undefined) {
      if (args.sprintId === null) return { sprint: null, sprintChanged: false };
      const found = sprints.find((s) => s.id === args.sprintId);
      if (!found) throw new VaultStoreError('INVALID_SPRINT', 'Sprint not found in project');
      return { sprint: found, sprintChanged: false };
    }

    const explicitGoal = args.sprintGoal?.trim();
    const extractedHeading = extractHandoffHeading(args.markdown)?.trim();
    const desiredGoal = explicitGoal || extractedHeading || undefined;
    const explicitSprintName = args.sprintName?.trim();

    if (explicitSprintName) {
      const reused = sprints.find((s) => s.name.trim().toLowerCase() === explicitSprintName.toLowerCase());
      if (reused) {
        const nextGoal = desiredGoal ?? reused.goal;
        const changed = nextGoal !== reused.goal;
        return { sprint: changed ? { ...reused, goal: nextGoal, updatedAt: now } : reused, sprintChanged: changed };
      }
    }

    const sprint1 = sprints.find((s) => s.name === 'SPRINT 1' && s.status === 'active');
    const anyTicketInSprint1 = sprint1 !== undefined;

    if (sprint1) {
      if (!anyTicketInSprint1 || true) {
        const nextName = explicitSprintName ?? sprint1.name;
        const nextGoal = desiredGoal ?? sprint1.goal;
        const changed = nextName !== sprint1.name || nextGoal !== sprint1.goal;
        if (changed) {
          const dup = sprints.find(
            (s) => s.id !== sprint1.id && s.name.trim().toLowerCase() === nextName.trim().toLowerCase(),
          );
          if (dup) throw new VaultStoreError('CONFLICT', 'Sprint name already exists: ' + nextName);
          return {
            sprint: { ...sprint1, name: nextName, goal: nextGoal, updatedAt: now },
            sprintChanged: true,
          };
        }
        return { sprint: sprint1, sprintChanged: false };
      }
    }

    let maxOrder = 0;
    let maxSprintNum = 0;
    for (const s of sprints) {
      maxOrder = Math.max(maxOrder, s.orderIndex);
      const m = /^SPRINT\s+(\d+)$/i.exec(s.name.trim());
      if (m?.[1]) {
        const num = Number(m[1]);
        if (Number.isSafeInteger(num)) maxSprintNum = Math.max(maxSprintNum, num);
      }
    }
    const nextOrder = maxOrder + 1;

    if (explicitSprintName) {
      const dup = sprints.find((s) => s.name.trim().toLowerCase() === explicitSprintName.toLowerCase());
      if (dup) throw new VaultStoreError('CONFLICT', 'Sprint name already exists: ' + explicitSprintName);
      return {
        sprint: {
          id: 'sprint_' + randomUUID(),
          projectId: handle.state.id,
          name: explicitSprintName,
          goal: desiredGoal,
          status: 'active',
          orderIndex: nextOrder,
          startedAt: now,
          createdAt: now,
          updatedAt: now,
        },
        sprintChanged: true,
      };
    }

    const baseN = Math.max(maxOrder + 1, maxSprintNum + 1);
    let candidate = 'SPRINT ' + baseN;
    let attempt = 0;
    while (sprints.some((s) => s.name.trim().toLowerCase() === candidate.toLowerCase()) && attempt < 50) {
      attempt += 1;
      candidate = 'SPRINT ' + (baseN + attempt);
    }

    return {
      sprint: {
        id: 'sprint_' + randomUUID(),
        projectId: handle.state.id,
        name: candidate,
        goal: desiredGoal,
        status: 'active',
        orderIndex: nextOrder,
        startedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      sprintChanged: true,
    };
  }

  /* ------------------------------ attachments ----------------------------- */

  async saveAttachment(input: SaveAttachmentInput): Promise<SaveAttachmentResult> {
    const bytes = input.bytes instanceof Uint8Array
      ? input.bytes
      : new Uint8Array(input.bytes as ArrayBuffer);
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new VaultStoreError('ATTACHMENT_TOO_LARGE', 'Attachment exceeds 10 MiB limit');
    }

    const handle = await this.resolveProject(input.projectId);
    const ext = path.extname(input.filename || '') || extFromContentType(input.contentType) || '.bin';
    const key = randomUUID() + ext;
    const dir = attachmentsDir(handle.dir);
    await fs.mkdir(dir, { recursive: true });
    const fullPath = path.join(dir, key);
    await writeFileDirectWithRetry(fullPath, Buffer.from(bytes).toString('base64'));
    // Rewrite raw bytes (the JSON string writer is for text notes only).
    await fs.writeFile(fullPath, Buffer.from(bytes));

    const relativePath = 'Attachments/' + key;
    return {
      key,
      relativePath,
      obsidianEmbed: '![[' + relativePath + ']]',
      bytes: bytes.byteLength,
    };
  }

  /* ---------------------------- MCP dispatcher --------------------------- */

  async executeMcpTool(
    toolName: string,
    rawArgs: unknown,
    actor = 'agent',
  ): Promise<McpToolCallResult> {
    const args = rawArgs ?? {};
    try {
      switch (toolName) {
        case 'list_projects': {
          const parsed = ListProjectsArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid arguments');
          const projects = (await this.listProjects()).map((p) => ({
            id: p.id,
            slug: p.slug,
            name: p.name,
            keyPrefix: p.keyPrefix,
            ...(p.repoPath ? { repoPath: p.repoPath } : {}),
          }));
          return okJson({ projects });
        }

        case 'import_handoff': {
          const parsed = ImportHandoffArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid import_handoff arguments');
          const imported = await this.importHandoff(
            {
              projectId: parsed.data.projectId,
              markdown: parsed.data.markdown,
              ...(parsed.data.targetStatus !== undefined ? { targetStatus: parsed.data.targetStatus } : {}),
              ...(parsed.data.upsert !== undefined ? { upsert: parsed.data.upsert } : {}),
              ...(parsed.data.sprintId !== undefined ? { sprintId: parsed.data.sprintId } : {}),
              ...(parsed.data.sprintName !== undefined ? { sprintName: parsed.data.sprintName } : {}),
              ...(parsed.data.sprintGoal !== undefined ? { sprintGoal: parsed.data.sprintGoal } : {}),
              ...(parsed.data.harness !== undefined ? { harness: parsed.data.harness } : {}),
              source: 'mcp',
            },
            actor,
          );
          return okJson({
            projectId: imported.projectId,
            sprintId: imported.sprintId,
            sprint: imported.sprint,
            source: 'mcp_push',
            count: imported.results.length,
            tickets: imported.results.map((item) => ({
              action: item.action,
              id: item.ticket.id,
              ticketKey: item.ticket.ticketKey,
              status: item.ticket.status,
              taskCount: item.ticket.tasks.length,
            })),
          });
        }

        case 'list_tasks': {
          const parsed = ListTasksArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid list_tasks arguments');
          const res = await this.listTasks({
            ...(parsed.data.projectId !== undefined ? { projectId: parsed.data.projectId } : {}),
            ...(parsed.data.sprintId !== undefined ? { sprintId: parsed.data.sprintId } : {}),
            ...(parsed.data.ticketKey !== undefined ? { ticketKey: parsed.data.ticketKey } : {}),
            ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
            ...(parsed.data.isDone !== undefined ? { isDone: parsed.data.isDone } : {}),
            ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
            ...(parsed.data.offset !== undefined ? { offset: parsed.data.offset } : {}),
          });
          return okJson({ tasks: res.tasks });
        }

        case 'get_ticket_spec': {
          const parsed = GetTicketSpecArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'taskKey or ticketKey is required');
          const spec = await this.getTicketSpec({
            ...(parsed.data.ticketKey !== undefined ? { ticketKey: parsed.data.ticketKey } : {}),
            ...(parsed.data.taskKey !== undefined ? { taskKey: parsed.data.taskKey } : {}),
          });
          return {
            content: [{ type: 'text', text: spec.prompt }],
            structuredContent: spec.structuredContent,
          };
        }

        case 'update_task': {
          const parsed = UpdateTaskArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid update_task arguments');
          const res = await this.updateTask(
            {
              ...(parsed.data.ticketKey !== undefined ? { ticketKey: parsed.data.ticketKey } : {}),
              ...(parsed.data.taskKey !== undefined ? { taskKey: parsed.data.taskKey } : {}),
              ...(parsed.data.claim !== undefined ? { claim: parsed.data.claim } : {}),
              ...(parsed.data.claimedBy !== undefined ? { claimedBy: parsed.data.claimedBy } : {}),
              ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
              ...(parsed.data.isDone !== undefined ? { isDone: parsed.data.isDone } : {}),
              ...(parsed.data.sprintId !== undefined ? { sprintId: parsed.data.sprintId } : {}),
              ...(parsed.data.handoffDelta !== undefined ? { handoffDelta: parsed.data.handoffDelta } : {}),
              ...(parsed.data.verifiedBy !== undefined ? { verifiedBy: parsed.data.verifiedBy } : {}),
              ...(parsed.data.verifyVerdict !== undefined ? { verifyVerdict: parsed.data.verifyVerdict } : {}),
              ...(parsed.data.verifyEvidence !== undefined ? { verifyEvidence: parsed.data.verifyEvidence } : {}),
              ...(parsed.data.comment !== undefined ? { comment: parsed.data.comment } : {}),
              ...(parsed.data.prUrl !== undefined ? { prUrl: parsed.data.prUrl } : {}),
              forceOverride: parsed.data.forceOverride,
            },
            actor,
          );
          return okJson(res);
        }

        case 'flag_blocker': {
          const parsed = FlagBlockerArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'ticketKey and blockedByTicketKey are required');
          const res = await this.flagBlocker(
            {
              ticketKey: parsed.data.ticketKey,
              blockedByTicketKey: parsed.data.blockedByTicketKey,
              ...(parsed.data.reason !== undefined ? { reason: parsed.data.reason } : {}),
            },
            actor,
          );
          return okJson(res);
        }

        case 'get_board': {
          const parsed = GetBoardArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid get_board arguments');
          const res = await this.getBoard({
            projectId: parsed.data.projectId,
            ...(parsed.data.ifVersion !== undefined ? { ifVersion: parsed.data.ifVersion } : {}),
            ...(parsed.data.includeLogs !== undefined ? { includeLogs: parsed.data.includeLogs } : {}),
          });
          return okJson(res);
        }

        case 'complete_sprint': {
          const parsed = CompleteSprintArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid complete_sprint arguments');
          const res = await this.completeSprint(
            {
              projectId: parsed.data.projectId,
              ...(parsed.data.sprintId !== undefined ? { sprintId: parsed.data.sprintId } : {}),
            },
            actor,
          );
          return okJson(res);
        }

        case 'rename_sprint': {
          const parsed = RenameSprintArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid rename_sprint arguments');
          const res = await this.renameSprint({
            projectId: parsed.data.projectId,
            sprintId: parsed.data.sprintId,
            name: parsed.data.name,
          });
          return okJson(res);
        }

        case 'rename_project': {
          const parsed = RenameProjectArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'Invalid rename_project arguments');
          const res = await this.renameProject({
            projectId: parsed.data.projectId,
            name: parsed.data.name,
          });
          return okJson(res);
        }

        case 'add_task': {
          const parsed = AddTaskArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'ticketKey and title are required');
          const res = await this.addTask({ ticketKey: parsed.data.ticketKey, title: parsed.data.title }, actor);
          return okJson(res);
        }

        case 'unflag_blocker': {
          const parsed = UnflagBlockerArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'ticketKey and blockedByTicketKey are required');
          const res = await this.unflagBlocker(
            { ticketKey: parsed.data.ticketKey, blockedByTicketKey: parsed.data.blockedByTicketKey },
            actor,
          );
          return okJson(res);
        }

        case 'delete_ticket': {
          const parsed = DeleteTicketArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'ticketKey is required');
          const res = await this.deleteTicket(
            {
              ticketKey: parsed.data.ticketKey,
              ...(parsed.data.confirmTicketKey !== undefined
                ? { confirmTicketKey: parsed.data.confirmTicketKey }
                : {}),
            },
            actor,
          );
          return okJson(res);
        }

        case 'delete_task': {
          const parsed = DeleteTaskArgsSchema.safeParse(args);
          if (!parsed.success) return errJson('VALIDATION_ERROR', 'taskKey is required');
          const res = await this.deleteTask(
            {
              taskKey: parsed.data.taskKey,
              ...(parsed.data.ticketKey !== undefined ? { ticketKey: parsed.data.ticketKey } : {}),
            },
            actor,
          );
          return okJson(res);
        }

        default:
          return errJson('VALIDATION_ERROR', 'Unknown tool: ' + toolName);
      }
    } catch (err) {
      if (err instanceof VaultStoreError) {
        return errJson(err.code, err.message, Object.keys(err.extra).length > 0 ? err.extra : undefined);
      }
      throw err;
    }
  }
}

function TicketKeyFor(ticketKey: string, n: number): string {
  return TaskKeySchema.parse(ticketKey + '.T' + n);
}

function parseShortTicketNumber(ticketKey: string): number {
  const match = /^T(\d+)$/i.exec(ticketKey.trim());
  const parsed = match?.[1] === undefined ? NaN : Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function extFromContentType(contentType: string | undefined): string | undefined {
  if (!contentType) return undefined;
  const map: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'application/json': '.json',
  };
  return map[contentType.toLowerCase()];
}
