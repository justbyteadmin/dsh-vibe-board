import { z } from 'zod';

/**
 * Canonical VibeBoard ticket statuses. These five statuses are the single
 * source of truth across the whole board (UI, API, MCP, websocket events).
 */
export const CANONICAL_STATUSES = [
  'backlog',
  'ready',
  'in_progress',
  'in_review',
  'done',
] as const;

export const TicketStatusSchema = z.enum(CANONICAL_STATUSES);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const TicketTypeSchema = z.enum([
  'feature',
  'bug',
  'chore',
  'spike',
  'refactor',
  'docs',
]);
export type TicketType = z.infer<typeof TicketTypeSchema>;

export const TicketPrioritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type TicketPriority = z.infer<typeof TicketPrioritySchema>;

export const TicketSourceSchema = z.enum(['manual', 'handoff_paste', 'mcp', 'import']);
export type TicketSource = z.infer<typeof TicketSourceSchema>;

export const SprintStatusSchema = z.enum(['planned', 'active', 'completed', 'archived']);
export type SprintStatus = z.infer<typeof SprintStatusSchema>;

export const TicketLogKindSchema = z.enum([
  'status_change',
  'claim',
  'release',
  'task_toggle',
  'handoff_delta',
  'comment',
  'system',
]);
export type TicketLogKind = z.infer<typeof TicketLogKindSchema>;

/**
 * Task keys are always `<TICKET_KEY>.T<N>` where N is a positive integer.
 */
export const TaskKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+\.T[1-9]\d*$/, 'taskKey must match <TICKET_KEY>.T<N>');
export type TaskKey = z.infer<typeof TaskKeySchema>;

const NonEmptyString = z.string().min(1);

export const ProjectSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  keyPrefix: z.string().default('VB'),
  description: z.string().optional(),
  repoPath: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const SprintSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  goal: z.string().optional(),
  status: SprintStatusSchema.default('active'),
  orderIndex: z.number().int().default(0),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Sprint = z.infer<typeof SprintSchema>;

/**
 * Verifier verdict recorded on a task by an independent reviewer. Tasks
 * without a verdict are unverified.
 */
export const VerifyVerdictSchema = z.enum(['pass', 'fail']);
export type VerifyVerdict = z.infer<typeof VerifyVerdictSchema>;

export const TicketTaskSchema = z.object({
  id: z.string(),
  ticketId: z.string(),
  taskKey: TaskKeySchema,
  orderIndex: z.number().int().min(0),
  title: z.string(),
  isDone: z.boolean().default(false),
  blockedBy: z.array(NonEmptyString).default([]),
  verify: z.string().optional(),
  handoffDelta: z.string().optional(),
  completedAt: z.string().optional(),
  verifiedBy: z.string().optional(),
  verifyVerdict: VerifyVerdictSchema.optional(),
  verifyEvidence: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type TicketTask = z.infer<typeof TicketTaskSchema>;

export const TaskSummarySchema = z.object({
  ticketKey: z.string(),
  taskKey: TaskKeySchema,
  title: z.string(),
  status: TicketStatusSchema,
  priority: TicketPrioritySchema,
  isDone: z.boolean(),
  blockedBy: z.array(NonEmptyString).default([]),
  verify: z.string().optional(),
  isBlocker: z.boolean().default(false),
  isBlocked: z.boolean().default(false),
  blocks: z.array(z.string()).default([]),
});
export type TaskSummary = z.infer<typeof TaskSummarySchema>;

export const TicketSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sprintId: z.string().nullable().optional(),
  ticketKey: z.string(),
  title: z.string(),
  type: TicketTypeSchema.default('feature'),
  priority: TicketPrioritySchema.default('medium'),
  status: TicketStatusSchema.default('backlog'),
  position: z.number().int().default(0),
  claimedBy: z.string().nullable().default(null),
  source: TicketSourceSchema.default('manual'),
  sourceHarness: z.string().nullable().optional(),
  blockedBy: z.array(z.string()).default([]),
  externalBlockers: z.array(z.string()).default([]),
  blocks: z.array(z.string()).default([]),
  isBlocker: z.boolean().default(false),
  isBlocked: z.boolean().default(false),
  files: z.array(z.string()).default([]),
  context: z.string().optional(),
  precheck: z.string().optional(),
  contracts: z.array(z.string()).default([]),
  verify: z.string().optional(),
  guard: z.string().optional(),
  notes: z.string().optional(),
  tasks: z.array(TicketTaskSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Ticket = z.infer<typeof TicketSchema>;

export const TicketLogSchema = z.object({
  id: z.string(),
  ticketId: z.string(),
  ticketKey: z.string().optional(),
  taskKey: TaskKeySchema.optional(),
  actor: z.string(),
  kind: TicketLogKindSchema,
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
});
export type TicketLog = z.infer<typeof TicketLogSchema>;

export const BoardSnapshotSchema = z.object({
  project: ProjectSchema,
  sprints: z.array(SprintSchema),
  tickets: z.array(TicketSchema),
  logs: z.array(TicketLogSchema).default([]),
  version: z.number().int().min(0).default(0),
  generatedAt: z.string(),
});
export type BoardSnapshot = z.infer<typeof BoardSnapshotSchema>;

export const SprintDeleteTicketActionSchema = z.enum([
  'none',
  'move_to_backlog',
  'delete_tickets',
]);
export type SprintDeleteTicketAction = z.infer<typeof SprintDeleteTicketActionSchema>;

export const WsBoardEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('board.snapshot'),
    payload: BoardSnapshotSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.created'),
    payload: TicketSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.upserted'),
    payload: TicketSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.updated'),
    payload: TicketSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.deleted'),
    payload: z.object({
      ticketId: z.string(),
      ticketKey: z.string().optional(),
    }),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.moved'),
    payload: z.object({
      ticketId: z.string(),
      status: TicketStatusSchema,
      position: z.number(),
    }),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ticket.claimed'),
    payload: z.object({
      ticketId: z.string(),
      claimedBy: z.string().nullable(),
    }),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('task.updated'),
    payload: z.object({
      ticketId: z.string(),
      task: TicketTaskSchema,
    }),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('log.appended'),
    payload: TicketLogSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('project.updated'),
    payload: ProjectSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('sprint.updated'),
    payload: SprintSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('sprint.deleted'),
    payload: z.object({
      sprintId: z.string(),
      ticketAction: SprintDeleteTicketActionSchema.optional(),
      deletedTicketIds: z.array(z.string()).optional(),
      unassignedTicketIds: z.array(z.string()).optional(),
    }),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('error'),
    payload: z.object({
      code: z.string(),
      message: z.string(),
    }),
    timestamp: z.string(),
  }),
]);
export type WsBoardEvent = z.infer<typeof WsBoardEventSchema>;

/**
 * Build a slim task projection suitable for board payloads and MCP responses.
 */
export function toTaskSummary(
  ticket: Pick<Ticket, 'ticketKey' | 'status' | 'priority'>,
  task: Pick<TicketTask, 'taskKey' | 'title' | 'isDone' | 'blockedBy' | 'verify'>,
  blockerMeta?: Partial<Pick<TaskSummary, 'isBlocker' | 'isBlocked' | 'blocks'>>,
): TaskSummary {
  return {
    ticketKey: ticket.ticketKey,
    taskKey: task.taskKey,
    title: task.title,
    status: ticket.status,
    priority: ticket.priority,
    isDone: task.isDone,
    blockedBy: [...task.blockedBy],
    ...(task.verify !== undefined ? { verify: task.verify } : {}),
    isBlocker: blockerMeta?.isBlocker ?? false,
    isBlocked: blockerMeta?.isBlocked ?? false,
    blocks: blockerMeta?.blocks ? [...blockerMeta.blocks] : [],
  };
}
