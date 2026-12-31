import {
  CANONICAL_STATUSES,
  computeTicketBlockerDetails,
  type BlockerMetaTicketInput,
  type Project,
  type Sprint,
  type Ticket,
  type TicketStatus,
} from '@vibeboard/shared';
import { listProjectHandles, type ProjectHandle } from './note_io.js';
import type { ProjectNoteData, SprintNoteData } from './markdown.js';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const BOARD_LOG_LIMIT = 50;
/** Canonical statuses that are gated behind unresolved upstream blockers. */
export const BLOCKED_RESTRICTED_STATUSES = new Set<TicketStatus>(['in_progress', 'in_review', 'done']);

/**
 * Definition-of-ready check (TICKETBO-2): a ticket may move to ready when its
 * verify text is non-empty and it carries at least one non-whitespace contract;
 * spike and docs tickets are exempt. Returns the missing field names in canonical
 * order ('verify' before 'contracts'); an empty array means ready-eligible. Shared
 * by the engine updateTicket gate and the handoff import gate so both name the
 * same fields.
 */
export function missingDefinitionOfReadyFields(ticket: {
  type?: string | null;
  verify?: string | null;
  contracts?: readonly unknown[] | null;
}): string[] {
  const ticketType = typeof ticket.type === 'string' ? ticket.type.trim().toLowerCase() : '';
  if (ticketType === 'spike' || ticketType === 'docs') return [];
  const missing: string[] = [];
  const verifyText = typeof ticket.verify === 'string' ? ticket.verify.trim() : '';
  if (verifyText === '') missing.push('verify');
  const contractCount = Array.isArray(ticket.contracts)
    ? ticket.contracts.filter((entry) => typeof entry === 'string' && entry.trim() !== '').length
    : 0;
  if (contractCount < 1) missing.push('contracts');
  return missing;
}

export type VaultStoreErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'INVALID_STATUS'
  | 'INVALID_SPRINT'
  | 'UPSTREAM_BLOCKED'
  | 'CYCLE_DETECTED'
  | 'CROSS_PROJECT_DEPENDENCY'
  | 'SPRINT_ALREADY_COMPLETED'
  | 'SPRINT_NOT_EMPTY'
  | 'CONFIRM_NAME_MISMATCH'
  | 'CONFIRM_KEY_MISMATCH'
  | 'CONFLICT'
  | 'EMPTY_HANDOFF'
  | 'ATTACHMENT_TOO_LARGE';

export class VaultStoreError extends Error {
  constructor(
    readonly code: VaultStoreErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'VaultStoreError';
  }
}

export interface VaultContext {
  vaultPath: string;
  locksDir: string;
  backupsDir: string;
  now(): string;
  withLock<T>(fn: () => Promise<T>): Promise<T>;
  writeNote(filePath: string, content: string): Promise<void>;
}

export function normalizeTicketStatus(raw: string): TicketStatus | undefined {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const match = (CANONICAL_STATUSES as readonly string[]).find((status) => status === normalized);
  return match as TicketStatus | undefined;
}

export function slugifyProjectName(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'project';
}

export function normalizeTitleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function parseTicketNumber(ticketKey: string, keyPrefix: string): number {
  const escaped = keyPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp('^' + escaped + '-(\\d+)$', 'i').exec(ticketKey);
  const parsed = match?.[1] === undefined ? NaN : Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

export function parseShortTicketNumber(ticketKey: string): number {
  const match = /^T(\d+)$/i.exec(ticketKey.trim());
  const parsed = match?.[1] === undefined ? NaN : Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

export function parseTaskNumber(taskKey: string): number {
  const match = /\.T([1-9]\d*)$/.exec(taskKey);
  const parsed = match?.[1] === undefined ? NaN : Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

export function toProjectShape(state: ProjectNoteData): Project {
  return {
    id: state.id,
    slug: state.slug,
    name: state.name,
    keyPrefix: state.keyPrefix,
    ...(state.description !== undefined ? { description: state.description } : {}),
    ...(state.repoPath !== undefined ? { repoPath: state.repoPath } : {}),
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}

export function toSprintShape(data: SprintNoteData): Sprint {
  return {
    id: data.id,
    projectId: data.projectId,
    name: data.name,
    ...(data.goal !== undefined ? { goal: data.goal } : {}),
    status: data.status,
    orderIndex: data.orderIndex,
    ...(data.startedAt !== undefined ? { startedAt: data.startedAt } : {}),
    ...(data.endedAt !== undefined ? { endedAt: data.endedAt } : {}),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

export function toBlockerInputs(tickets: readonly Ticket[]): BlockerMetaTicketInput[] {
  return tickets.map((ticket) => ({
    ticketKey: ticket.ticketKey,
    status: ticket.status,
    blockedBy: ticket.blockedBy,
    tasks: ticket.tasks.map((task) => ({
      taskKey: task.taskKey,
      isDone: task.isDone,
      blockedBy: task.blockedBy,
    })),
  }));
}

/**
 * Recomputes derived blocker metadata (`blocks`, `isBlocker`, `isBlocked`) for a
 * project ticket set.
 */
export function hydrateBlockerMeta(tickets: readonly Ticket[]): Ticket[] {
  const details = computeTicketBlockerDetails(toBlockerInputs(tickets));
  return tickets.map((ticket) => {
    const meta = details.get(ticket.ticketKey);
    return {
      ...ticket,
      blocks: meta?.blocks ?? [],
      isBlocker: meta?.isBlocker ?? false,
      isBlocked: meta?.isBlocked ?? false,
    };
  });
}

export async function listHandles(ctx: VaultContext): Promise<ProjectHandle[]> {
  return listProjectHandles(ctx.vaultPath);
}

export async function resolveProject(ctx: VaultContext, ref: string): Promise<ProjectHandle> {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    throw new VaultStoreError('VALIDATION_ERROR', 'projectId is required');
  }
  const handles = await listProjectHandles(ctx.vaultPath);
  const upper = trimmed.toUpperCase();
  const found = handles.find(
    (handle) =>
      handle.state.id === trimmed ||
      handle.state.slug === trimmed ||
      handle.state.keyPrefix.toUpperCase() === upper,
  );
  if (!found) {
    throw new VaultStoreError('NOT_FOUND', 'Project not found: ' + trimmed);
  }
  return found;
}
