import type { SprintStatus } from './schemas.js';

export type CompletedSprintStatus = 'completed' | 'archived';

export interface SprintQueueItemInput {
  id: string;
  name: string;
  status: SprintStatus | string;
  orderIndex: number;
  createdAt?: string;
}

export interface RankedSprint<T extends SprintQueueItemInput = SprintQueueItemInput> {
  sprint: T;
  queueRank: number | null;
  displayLabel: string;
  isCompleted: boolean;
}

export interface PartitionedSprints<T extends SprintQueueItemInput = SprintQueueItemInput> {
  open: RankedSprint<T>[];
  completed: RankedSprint<T>[];
  all: RankedSprint<T>[];
  byId: Map<string, RankedSprint<T>>;
}

/**
 * Returns true when a sprint status represents a completed or archived sprint.
 */
export function isCompletedSprintStatus(
  status: SprintStatus | string,
): status is CompletedSprintStatus {
  return status === 'completed' || status === 'archived';
}

/**
 * Formats a display-only sprint label (`N. <name>` for ranked open sprints,
 * `✓ <name>` for completed/archived sprints) without mutating `sprint.name`.
 */
export function formatSprintDisplayLabel(
  sprint: Pick<SprintQueueItemInput, 'name' | 'status'>,
  queueRank?: number | null,
): string {
  if (isCompletedSprintStatus(sprint.status)) {
    return `✓ ${sprint.name}`;
  }
  if (typeof queueRank === 'number' && Number.isFinite(queueRank) && queueRank >= 1) {
    return `${Math.floor(queueRank)}. ${sprint.name}`;
  }
  return sprint.name;
}

/**
 * Partitions sprints into open (`active`/`planned`, sorted oldest-open-first with
 * 1-based `queueRank`) and completed (`completed`/`archived`, sorted newest-first),
 * returning ranked entries and an `id` lookup map without mutating inputs.
 */
export function partitionAndRankSprints<T extends SprintQueueItemInput>(
  sprints: readonly T[],
): PartitionedSprints<T> {
  const openRaw: T[] = [];
  const completedRaw: T[] = [];

  for (const sprint of sprints) {
    if (isCompletedSprintStatus(sprint.status)) {
      completedRaw.push(sprint);
    } else {
      openRaw.push(sprint);
    }
  }

  openRaw.sort((a, b) => {
    if (a.orderIndex !== b.orderIndex) {
      return a.orderIndex - b.orderIndex;
    }
    return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
  });

  completedRaw.sort((a, b) => {
    if (b.orderIndex !== a.orderIndex) {
      return b.orderIndex - a.orderIndex;
    }
    return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  });

  const open: RankedSprint<T>[] = openRaw.map((sprint, index) => {
    const queueRank = index + 1;
    return {
      sprint,
      queueRank,
      displayLabel: formatSprintDisplayLabel(sprint, queueRank),
      isCompleted: false,
    };
  });

  const completed: RankedSprint<T>[] = completedRaw.map((sprint) => ({
    sprint,
    queueRank: null,
    displayLabel: formatSprintDisplayLabel(sprint, null),
    isCompleted: true,
  }));

  const all: RankedSprint<T>[] = [...open, ...completed];
  const byId = new Map<string, RankedSprint<T>>(
    all.map((entry) => [entry.sprint.id, entry]),
  );

  return { open, completed, all, byId };
}
