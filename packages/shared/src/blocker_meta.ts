import type { TicketStatus } from './schemas.js';

export interface BlockerMetaTaskInput {
  taskKey: string;
  isDone: boolean;
  blockedBy?: readonly string[];
}

export interface BlockerMetaTicketInput {
  ticketKey: string;
  status: TicketStatus;
  blockedBy?: readonly string[];
  tasks?: readonly BlockerMetaTaskInput[];
}

export interface TicketBlockerMeta {
  blocks: string[];
  isBlocker: boolean;
  isBlocked: boolean;
}

export interface TicketBlockerDetails extends TicketBlockerMeta {
  ticketLevelBlockers: string[];
  unresolvedTaskBlockers: Record<string, string[]>;
  canPullToChat: boolean;
}

export interface ProjectBlockerCascadeDiff {
  affectedTicketKeys: string[];
  unblockedTickets: string[];
  unblockedTasks: string[];
  reblockedTickets: string[];
  reblockedTasks: string[];
}

/**
 * Computes detailed active blocker metadata (`blocks`, `isBlocker`, `isBlocked`,
 * `ticketLevelBlockers`, `unresolvedTaskBlockers`, `canPullToChat`) for each ticket:
 * - `blocks`: active (non-done) downstream ticket keys blocked by this ticket (empty if this ticket is `done`).
 * - `isBlocker`: true when `blocks.length > 0`.
 * - `ticketLevelBlockers`: deduplicated unresolved `blockedBy` references on the ticket itself.
 * - `unresolvedTaskBlockers`: per-incomplete-task map of effective unresolved blockers
 *   (`ticketLevelBlockers` + that task's unresolved `blockedBy` refs).
 * - `isBlocked`: true when `ticketLevelBlockers.length > 0` or any incomplete task has unresolved blockers.
 * - `canPullToChat`: true if `ticket.status === 'done'` OR (`ticketLevelBlockers.length === 0` AND
 *   (`tasks.length === 0` OR every task is done OR >=1 incomplete task has 0 unresolved blockers)).
 */
export function computeTicketBlockerDetails(
  tickets: readonly BlockerMetaTicketInput[],
): Map<string, TicketBlockerDetails> {
  const ticketByKey = new Map<string, BlockerMetaTicketInput>();
  const taskByKey = new Map<string, { ticketKey: string; task: BlockerMetaTaskInput }>();
  const blocksSetByKey = new Map<string, Set<string>>();
  const ticketLevelBlockersByKey = new Map<string, string[]>();
  const unresolvedTaskBlockersByKey = new Map<string, Record<string, string[]>>();
  const isBlockedByKey = new Map<string, boolean>();
  const canPullToChatByKey = new Map<string, boolean>();

  for (const ticket of tickets) {
    ticketByKey.set(ticket.ticketKey, ticket);
    blocksSetByKey.set(ticket.ticketKey, new Set<string>());
    ticketLevelBlockersByKey.set(ticket.ticketKey, []);
    unresolvedTaskBlockersByKey.set(ticket.ticketKey, {});
    isBlockedByKey.set(ticket.ticketKey, false);
    canPullToChatByKey.set(ticket.ticketKey, ticket.status === 'done');

    for (const task of ticket.tasks ?? []) {
      taskByKey.set(task.taskKey, { ticketKey: ticket.ticketKey, task });
    }
  }

  const resolveBlocker = (
    ref: string,
    downstreamTicketKey: string,
  ): { unresolved: boolean; upstreamTicketKey?: string } => {
    const upstreamTicket = ticketByKey.get(ref);
    if (upstreamTicket) {
      if (upstreamTicket.status === 'done') {
        return { unresolved: false };
      }
      return {
        unresolved: true,
        upstreamTicketKey: upstreamTicket.ticketKey !== downstreamTicketKey ? upstreamTicket.ticketKey : undefined,
      };
    }

    const upstreamTask = taskByKey.get(ref);
    if (upstreamTask) {
      const parentTicket = ticketByKey.get(upstreamTask.ticketKey);
      const isResolved = upstreamTask.task.isDone || parentTicket?.status === 'done';
      if (isResolved) {
        return { unresolved: false };
      }
      return {
        unresolved: true,
        upstreamTicketKey: upstreamTask.ticketKey !== downstreamTicketKey ? upstreamTask.ticketKey : undefined,
      };
    }

    // Unknown/missing upstream key is treated as unresolved.
    return { unresolved: true };
  };

  for (const ticket of tickets) {
    if (ticket.status === 'done') {
      continue;
    }

    const ticketLevelSet = new Set<string>();
    for (const ref of ticket.blockedBy ?? []) {
      const res = resolveBlocker(ref, ticket.ticketKey);
      if (res.unresolved) {
        ticketLevelSet.add(ref);
        if (res.upstreamTicketKey) {
          blocksSetByKey.get(res.upstreamTicketKey)?.add(ticket.ticketKey);
        }
      }
    }

    const ticketLevelBlockers = [...ticketLevelSet];
    ticketLevelBlockersByKey.set(ticket.ticketKey, ticketLevelBlockers);

    const unresolvedTaskBlockers: Record<string, string[]> = {};
    const tasks = ticket.tasks ?? [];
    let incompleteTaskCount = 0;
    let hasUnblockedIncompleteTask = false;

    for (const task of tasks) {
      if (task.isDone) {
        continue;
      }
      incompleteTaskCount += 1;

      const effectiveSet = new Set<string>(ticketLevelBlockers);
      for (const ref of task.blockedBy ?? []) {
        const res = resolveBlocker(ref, ticket.ticketKey);
        if (res.unresolved) {
          effectiveSet.add(ref);
          if (res.upstreamTicketKey) {
            blocksSetByKey.get(res.upstreamTicketKey)?.add(ticket.ticketKey);
          }
        }
      }

      if (effectiveSet.size > 0) {
        unresolvedTaskBlockers[task.taskKey] = [...effectiveSet];
      } else {
        hasUnblockedIncompleteTask = true;
      }
    }

    unresolvedTaskBlockersByKey.set(ticket.ticketKey, unresolvedTaskBlockers);

    const isBlocked =
      ticketLevelBlockers.length > 0 || Object.keys(unresolvedTaskBlockers).length > 0;
    if (isBlocked) {
      isBlockedByKey.set(ticket.ticketKey, true);
    }

    const canPullToChat =
      ticketLevelBlockers.length === 0 &&
      (tasks.length === 0 || incompleteTaskCount === 0 || hasUnblockedIncompleteTask);
    canPullToChatByKey.set(ticket.ticketKey, canPullToChat);
  }

  const result = new Map<string, TicketBlockerDetails>();
  for (const ticket of tickets) {
    const blocks = [...(blocksSetByKey.get(ticket.ticketKey) ?? [])];
    result.set(ticket.ticketKey, {
      blocks,
      isBlocker: blocks.length > 0,
      isBlocked: isBlockedByKey.get(ticket.ticketKey) ?? false,
      ticketLevelBlockers: ticketLevelBlockersByKey.get(ticket.ticketKey) ?? [],
      unresolvedTaskBlockers: unresolvedTaskBlockersByKey.get(ticket.ticketKey) ?? {},
      canPullToChat: canPullToChatByKey.get(ticket.ticketKey) ?? false,
    });
  }

  return result;
}

/**
 * Resolves detailed blocker metadata for a single ticket against a project ticket list.
 */
export function resolveTicketBlockerDetails(
  ticket: BlockerMetaTicketInput,
  allTickets: readonly BlockerMetaTicketInput[] = [ticket],
): TicketBlockerDetails {
  const existingIdx = allTickets.findIndex((candidate) => candidate.ticketKey === ticket.ticketKey);
  let ticketsInput: readonly BlockerMetaTicketInput[];
  if (existingIdx === -1) {
    ticketsInput = [...allTickets, ticket];
  } else if (allTickets[existingIdx] === ticket) {
    ticketsInput = allTickets;
  } else {
    ticketsInput = allTickets.map((candidate, idx) => (idx === existingIdx ? ticket : candidate));
  }

  return computeTicketBlockerDetails(ticketsInput).get(ticket.ticketKey)!;
}

/**
 * Computes active blocker metadata (`blocks`, `isBlocker`, `isBlocked`) for each ticket:
 * - `blocks`: active (non-done) downstream ticket keys blocked by this ticket (empty if this ticket is `done`).
 * - `isBlocker`: true when `blocks.length > 0`.
 * - `isBlocked`: true for non-done tickets with unresolved upstream `blockedBy` references
 *   or incomplete subtasks with unresolved `blockedBy` references.
 */
export function computeTicketBlockerMeta(
  tickets: readonly BlockerMetaTicketInput[],
): Map<string, TicketBlockerMeta> {
  const detailsByKey = computeTicketBlockerDetails(tickets);
  const result = new Map<string, TicketBlockerMeta>();
  for (const [ticketKey, details] of detailsByKey) {
    result.set(ticketKey, {
      blocks: details.blocks,
      isBlocker: details.isBlocker,
      isBlocked: details.isBlocked,
    });
  }

  return result;
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) {
    return false;
  }
  for (const item of setA) {
    if (!setB.has(item)) {
      return false;
    }
  }
  return true;
}

function sameTaskBlockerMap(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    const listA = a[key];
    const listB = b[key];
    if (!listA || !listB || !sameStringSet(listA, listB)) {
      return false;
    }
  }
  return true;
}

function hasActiveBlockerState(details: TicketBlockerDetails): boolean {
  return (
    details.isBlocked ||
    details.isBlocker ||
    details.blocks.length > 0 ||
    details.ticketLevelBlockers.length > 0 ||
    Object.keys(details.unresolvedTaskBlockers).length > 0
  );
}

function hasBlockerDetailsChanged(
  before: TicketBlockerDetails | undefined,
  after: TicketBlockerDetails | undefined,
): boolean {
  if (!before && !after) {
    return false;
  }
  if (!before && after) {
    return hasActiveBlockerState(after);
  }
  if (before && !after) {
    return hasActiveBlockerState(before);
  }
  const prev = before!;
  const next = after!;
  return (
    prev.isBlocked !== next.isBlocked ||
    prev.isBlocker !== next.isBlocker ||
    prev.canPullToChat !== next.canPullToChat ||
    !sameStringSet(prev.blocks, next.blocks) ||
    !sameStringSet(prev.ticketLevelBlockers, next.ticketLevelBlockers) ||
    !sameTaskBlockerMap(prev.unresolvedTaskBlockers, next.unresolvedTaskBlockers)
  );
}

/**
 * Diffs blocker metadata between `beforeTickets` and `afterTickets` to identify
 * every ticket whose `isBlocked`, `blocks`, `isBlocker`, `canPullToChat`, or
 * effective blockers changed, as well as active tickets/tasks that transitioned
 * to newly unblocked or re-blocked (excluding completed tickets/tasks).
 */
export function diffProjectBlockerCascade(
  beforeTickets: readonly BlockerMetaTicketInput[],
  afterTickets: readonly BlockerMetaTicketInput[],
): ProjectBlockerCascadeDiff {
  const beforeDetails = computeTicketBlockerDetails(beforeTickets);
  const afterDetails = computeTicketBlockerDetails(afterTickets);

  const beforeTicketByKey = new Map<string, BlockerMetaTicketInput>();
  const beforeTaskByKey = new Map<string, { ticketKey: string; task: BlockerMetaTaskInput }>();
  for (const ticket of beforeTickets) {
    beforeTicketByKey.set(ticket.ticketKey, ticket);
    for (const task of ticket.tasks ?? []) {
      beforeTaskByKey.set(task.taskKey, { ticketKey: ticket.ticketKey, task });
    }
  }

  const orderedTicketKeys: string[] = [];
  const seenTicketKeys = new Set<string>();
  for (const ticket of afterTickets) {
    if (!seenTicketKeys.has(ticket.ticketKey)) {
      seenTicketKeys.add(ticket.ticketKey);
      orderedTicketKeys.push(ticket.ticketKey);
    }
  }
  for (const ticket of beforeTickets) {
    if (!seenTicketKeys.has(ticket.ticketKey)) {
      seenTicketKeys.add(ticket.ticketKey);
      orderedTicketKeys.push(ticket.ticketKey);
    }
  }

  const affectedTicketKeys: string[] = [];
  for (const ticketKey of orderedTicketKeys) {
    if (hasBlockerDetailsChanged(beforeDetails.get(ticketKey), afterDetails.get(ticketKey))) {
      affectedTicketKeys.push(ticketKey);
    }
  }

  const unblockedTickets: string[] = [];
  const unblockedTasks: string[] = [];
  const reblockedTickets: string[] = [];
  const reblockedTasks: string[] = [];

  for (const afterTicket of afterTickets) {
    if (afterTicket.status === 'done') {
      continue;
    }

    const beforeTicket = beforeTicketByKey.get(afterTicket.ticketKey);
    const beforeBlocked = beforeDetails.get(afterTicket.ticketKey)?.isBlocked ?? false;
    const afterBlocked = afterDetails.get(afterTicket.ticketKey)?.isBlocked ?? false;

    if (beforeBlocked && !afterBlocked) {
      unblockedTickets.push(afterTicket.ticketKey);
    }
    if (beforeTicket !== undefined && !beforeBlocked && afterBlocked) {
      reblockedTickets.push(afterTicket.ticketKey);
    }

    for (const task of afterTicket.tasks ?? []) {
      if (task.isDone) {
        continue;
      }

      const beforeTaskEntry = beforeTaskByKey.get(task.taskKey);
      const beforeTaskBlocked = beforeTaskEntry
        ? (beforeDetails.get(beforeTaskEntry.ticketKey)?.unresolvedTaskBlockers[task.taskKey]?.length ?? 0) > 0
        : false;
      const afterTaskBlocked =
        (afterDetails.get(afterTicket.ticketKey)?.unresolvedTaskBlockers[task.taskKey]?.length ?? 0) > 0;

      if (beforeTaskBlocked && !afterTaskBlocked) {
        unblockedTasks.push(task.taskKey);
      }
      if (beforeTaskEntry !== undefined && !beforeTaskBlocked && afterTaskBlocked) {
        reblockedTasks.push(task.taskKey);
      }
    }
  }

  return {
    affectedTicketKeys,
    unblockedTickets,
    unblockedTasks,
    reblockedTickets,
    reblockedTasks,
  };
}
