import { describe, expect, it } from 'vitest';
import {
  computeTicketBlockerMeta,
  computeTicketBlockerDetails,
  resolveTicketBlockerDetails,
  diffProjectBlockerCascade,
  type BlockerMetaTicketInput,
} from '../src/index';

describe('computeTicketBlockerMeta', () => {
  it('returns an empty map for empty input', () => {
    expect(computeTicketBlockerMeta([]).size).toBe(0);
  });

  it('computes active blocks, isBlocker, and isBlocked for non-done tickets', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress', blockedBy: [] },
      { ticketKey: 'VB-2', status: 'ready', blockedBy: ['VB-1'] },
      { ticketKey: 'VB-3', status: 'done', blockedBy: ['VB-1'] },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-1')).toEqual({
      blocks: ['VB-2'],
      isBlocker: true,
      isBlocked: false,
    });
    expect(meta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
    });
    expect(meta.get('VB-3')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
  });

  it('auto-clears blocks, isBlocker, and isBlocked when upstream ticket is done', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'done', blockedBy: [] },
      { ticketKey: 'VB-2', status: 'ready', blockedBy: ['VB-1'] },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-1')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
    expect(meta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
  });

  it('marks ticket as isBlocked when referencing an unknown/missing upstream key', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-2', status: 'ready', blockedBy: ['VB-999'] },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
    });
  });

  it('handles incomplete subtask blockedBy for both intra-ticket and cross-ticket dependencies', () => {
    const tickets: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1.T1'] },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      },
      {
        ticketKey: 'VB-3',
        status: 'ready',
        tasks: [{ taskKey: 'VB-3.T1', isDone: true, blockedBy: ['VB-1'] }],
      },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-1')).toEqual({
      blocks: ['VB-2'],
      isBlocker: true,
      isBlocked: false,
    });
    expect(meta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
    });
    // Completed subtask does not block VB-3
    expect(meta.get('VB-3')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
  });

  it('clears subtask-induced block when upstream task is marked done', () => {
    const tickets: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: true }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1.T1'] }],
      },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-1')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
    expect(meta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
  });

  it('deduplicates downstream ticket keys in blocks[]', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'ready' },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1'] }],
      },
    ];

    const meta = computeTicketBlockerMeta(tickets);

    expect(meta.get('VB-1')).toEqual({
      blocks: ['VB-2'],
      isBlocker: true,
      isBlocked: false,
    });
  });

  it('ignores blockedBy and externalBlockers on done tickets and re-surfaces unresolved blockers when reopened', () => {
    const upstream: BlockerMetaTicketInput = {
      ticketKey: 'VB-1',
      status: 'in_progress',
    };
    const doneTicketWithExternal = {
      ticketKey: 'VB-2',
      status: 'done' as const,
      blockedBy: ['VB-1'],
      externalBlockers: ['Waiting on vendor API key'],
      tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1'] }],
    };

    const doneMeta = computeTicketBlockerMeta([upstream, doneTicketWithExternal]);

    expect(doneMeta.get('VB-1')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
    expect(doneMeta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });

    const reopenedMeta = computeTicketBlockerMeta([
      upstream,
      { ...doneTicketWithExternal, status: 'ready' },
    ]);

    expect(reopenedMeta.get('VB-1')).toEqual({
      blocks: ['VB-2'],
      isBlocker: true,
      isBlocked: false,
    });
    expect(reopenedMeta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
    });
  });

  it('ignores blockedBy on isDone subtasks and re-surfaces unresolved blockers when subtask is reopened', () => {
    const upstream: BlockerMetaTicketInput = {
      ticketKey: 'VB-1',
      status: 'in_progress',
      tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
    };
    const ticketWithDoneSubtask: BlockerMetaTicketInput = {
      ticketKey: 'VB-2',
      status: 'ready',
      tasks: [
        { taskKey: 'VB-2.T1', isDone: true, blockedBy: ['VB-1', 'VB-1.T1'] },
      ],
    };

    const doneSubtaskMeta = computeTicketBlockerMeta([upstream, ticketWithDoneSubtask]);

    expect(doneSubtaskMeta.get('VB-1')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });
    expect(doneSubtaskMeta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
    });

    const reopenedSubtaskMeta = computeTicketBlockerMeta([
      upstream,
      {
        ...ticketWithDoneSubtask,
        tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1', 'VB-1.T1'] }],
      },
    ]);

    expect(reopenedSubtaskMeta.get('VB-1')).toEqual({
      blocks: ['VB-2'],
      isBlocker: true,
      isBlocked: false,
    });
    expect(reopenedSubtaskMeta.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
    });
  });
});

describe('computeTicketBlockerDetails & resolveTicketBlockerDetails', () => {
  it('evaluates mixed-task tickets with partial vs all incomplete tasks blocked', () => {
    const tickets: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: false },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-1.T1'] },
        ],
      },
      {
        ticketKey: 'VB-3',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-3.T1', isDone: true, blockedBy: ['VB-1'] },
          { taskKey: 'VB-3.T2', isDone: false, blockedBy: ['VB-1.T1'] },
          { taskKey: 'VB-3.T3', isDone: false, blockedBy: ['VB-1'] },
        ],
      },
    ];

    const details = computeTicketBlockerDetails(tickets);

    expect(details.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {
        'VB-2.T2': ['VB-1.T1'],
      },
      canPullToChat: true,
    });

    expect(details.get('VB-3')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {
        'VB-3.T2': ['VB-1.T1'],
        'VB-3.T3': ['VB-1'],
      },
      canPullToChat: false,
    });
  });

  it('inherits and deduplicates ticket-level blockers onto incomplete tasks and disables pull', () => {
    const tickets: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [
          { taskKey: 'VB-2.T1', isDone: true, blockedBy: ['VB-1.T1'] },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-1', 'VB-1.T1'] },
          { taskKey: 'VB-2.T3', isDone: false },
        ],
      },
      {
        ticketKey: 'VB-3',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [],
      },
      {
        ticketKey: 'VB-4',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-4.T1', isDone: true }],
      },
      {
        ticketKey: 'VB-5',
        status: 'ready',
        tasks: [],
      },
      {
        ticketKey: 'VB-6',
        status: 'ready',
        tasks: [{ taskKey: 'VB-6.T1', isDone: true }],
      },
    ];

    const details = computeTicketBlockerDetails(tickets);

    expect(details.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: ['VB-1'],
      unresolvedTaskBlockers: {
        'VB-2.T2': ['VB-1', 'VB-1.T1'],
        'VB-2.T3': ['VB-1'],
      },
      canPullToChat: false,
    });
    expect(details.get('VB-3')?.canPullToChat).toBe(false);
    expect(details.get('VB-4')?.canPullToChat).toBe(false);
    expect(details.get('VB-5')).toMatchObject({ isBlocked: false, canPullToChat: true });
    expect(details.get('VB-6')).toMatchObject({ isBlocked: false, canPullToChat: true });
  });

  it('keeps intra-ticket T2 -> T1 pullable when T1 is unblocked and clears when T1 completes', () => {
    const initial: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: false },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      },
    ];

    expect(computeTicketBlockerDetails(initial).get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {
        'VB-2.T2': ['VB-2.T1'],
      },
      canPullToChat: true,
    });

    const afterT1Done: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-2',
        status: 'in_progress',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: true },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      },
    ];

    expect(computeTicketBlockerDetails(afterT1Done).get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
      canPullToChat: true,
    });
  });

  it('resolves cross-ticket task and ticket refs as upstream task or parent ticket completes', () => {
    const baseUpstream: BlockerMetaTicketInput = {
      ticketKey: 'VB-1',
      status: 'in_progress',
      tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
    };
    const downstreamMixed: BlockerMetaTicketInput = {
      ticketKey: 'VB-2',
      status: 'ready',
      tasks: [
        { taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1.T1'] },
        { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-1'] },
      ],
    };
    const downstreamTicketLevel: BlockerMetaTicketInput = {
      ticketKey: 'VB-3',
      status: 'ready',
      blockedBy: ['VB-1'],
    };

    const initial = computeTicketBlockerDetails([baseUpstream, downstreamMixed, downstreamTicketLevel]);
    expect(initial.get('VB-1')).toMatchObject({ blocks: ['VB-2', 'VB-3'], isBlocker: true });
    expect(initial.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {
        'VB-2.T1': ['VB-1.T1'],
        'VB-2.T2': ['VB-1'],
      },
      canPullToChat: false,
    });

    const afterTaskDone = computeTicketBlockerDetails([
      { ...baseUpstream, tasks: [{ taskKey: 'VB-1.T1', isDone: true }] },
      downstreamMixed,
      downstreamTicketLevel,
    ]);
    expect(afterTaskDone.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {
        'VB-2.T2': ['VB-1'],
      },
      canPullToChat: true,
    });
    expect(afterTaskDone.get('VB-3')).toMatchObject({
      ticketLevelBlockers: ['VB-1'],
      isBlocked: true,
      canPullToChat: false,
    });

    // Marking parent ticket done resolves both ticket-level and task-level refs even if VB-1.T1 is false
    const afterParentDone = computeTicketBlockerDetails([
      { ...baseUpstream, status: 'done' },
      downstreamMixed,
      downstreamTicketLevel,
    ]);
    expect(afterParentDone.get('VB-1')).toMatchObject({ blocks: [], isBlocker: false });
    expect(afterParentDone.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
      canPullToChat: true,
    });
    expect(afterParentDone.get('VB-3')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
      canPullToChat: true,
    });
  });

  it('treats done tickets as unblocked and pullable while excluding them from upstream blocks', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      {
        ticketKey: 'VB-2',
        status: 'done',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1'] }],
      },
    ];

    const details = computeTicketBlockerDetails(tickets);
    expect(details.get('VB-1')).toMatchObject({ blocks: [], isBlocker: false });
    expect(details.get('VB-2')).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
      canPullToChat: true,
    });
  });

  it('supports resolveTicketBlockerDetails with in-list, updated clone, external, and omitted allTickets', () => {
    const upstream: BlockerMetaTicketInput = { ticketKey: 'VB-1', status: 'in_progress' };
    const target: BlockerMetaTicketInput = {
      ticketKey: 'VB-2',
      status: 'ready',
      tasks: [
        { taskKey: 'VB-2.T1', isDone: false },
        { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1', 'VB-1'] },
      ],
    };

    expect(resolveTicketBlockerDetails(target, [upstream, target])).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: true,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: { 'VB-2.T2': ['VB-2.T1', 'VB-1'] },
      canPullToChat: true,
    });

    // Updated clone replaces matching ticketKey in allTickets
    const updatedTarget: BlockerMetaTicketInput = { ...target, blockedBy: ['VB-1'] };
    expect(resolveTicketBlockerDetails(updatedTarget, [upstream, target])).toMatchObject({
      ticketLevelBlockers: ['VB-1'],
      canPullToChat: false,
    });

    // Ticket not present in allTickets still resolves against allTickets
    expect(resolveTicketBlockerDetails(target, [upstream])).toMatchObject({
      unresolvedTaskBlockers: { 'VB-2.T2': ['VB-2.T1', 'VB-1'] },
      canPullToChat: true,
    });

    // Omitting allTickets evaluates intra-ticket dependencies on the ticket alone
    expect(
      resolveTicketBlockerDetails({
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: true },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      }),
    ).toEqual({
      blocks: [],
      isBlocker: false,
      isBlocked: false,
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
      canPullToChat: true,
    });
  });
});

describe('diffProjectBlockerCascade', () => {
  it('returns empty diff arrays when blocker state is unchanged', () => {
    const tickets: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      { ticketKey: 'VB-2', status: 'ready', blockedBy: ['VB-1'] },
    ];

    expect(diffProjectBlockerCascade(tickets, tickets)).toEqual({
      affectedTicketKeys: [],
      unblockedTickets: [],
      unblockedTasks: [],
      reblockedTickets: [],
      reblockedTasks: [],
    });
  });

  it('reports partial task unblock without marking the parent ticket unblocked', () => {
    const before: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1.T1'] },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-1'] },
        ],
      },
    ];
    const after: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: true }],
      },
      before[1]!,
    ];

    expect(diffProjectBlockerCascade(before, after)).toEqual({
      affectedTicketKeys: ['VB-2'],
      unblockedTickets: [],
      unblockedTasks: ['VB-2.T1'],
      reblockedTickets: [],
      reblockedTasks: [],
    });
  });

  it('cascades full unblocks on upstream ticket completion and intra-ticket task completion', () => {
    const beforeCross: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-2.T1', isDone: false }],
      },
    ];
    const afterCross: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'done' },
      beforeCross[1]!,
    ];

    expect(diffProjectBlockerCascade(beforeCross, afterCross)).toEqual({
      affectedTicketKeys: ['VB-1', 'VB-2'],
      unblockedTickets: ['VB-2'],
      unblockedTasks: ['VB-2.T1'],
      reblockedTickets: [],
      reblockedTasks: [],
    });

    const beforeIntra: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-2',
        status: 'in_progress',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: false },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      },
    ];
    const afterIntra: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-2',
        status: 'in_progress',
        tasks: [
          { taskKey: 'VB-2.T1', isDone: true },
          { taskKey: 'VB-2.T2', isDone: false, blockedBy: ['VB-2.T1'] },
        ],
      },
    ];

    expect(diffProjectBlockerCascade(beforeIntra, afterIntra)).toEqual({
      affectedTicketKeys: ['VB-2'],
      unblockedTickets: ['VB-2'],
      unblockedTasks: ['VB-2.T2'],
      reblockedTickets: [],
      reblockedTasks: [],
    });
  });

  it('detects re-blocked tickets and tasks when upstream or downstream tickets reopen', () => {
    const completedUpstream: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'done',
        tasks: [{ taskKey: 'VB-1.T1', isDone: true }],
      },
      {
        ticketKey: 'VB-2',
        status: 'ready',
        tasks: [{ taskKey: 'VB-2.T1', isDone: false, blockedBy: ['VB-1.T1'] }],
      },
      {
        ticketKey: 'VB-3',
        status: 'ready',
        blockedBy: ['VB-1'],
      },
    ];
    const reopenedUpstream: BlockerMetaTicketInput[] = [
      {
        ticketKey: 'VB-1',
        status: 'in_progress',
        tasks: [{ taskKey: 'VB-1.T1', isDone: false }],
      },
      completedUpstream[1]!,
      completedUpstream[2]!,
    ];

    expect(diffProjectBlockerCascade(completedUpstream, reopenedUpstream)).toEqual({
      affectedTicketKeys: ['VB-1', 'VB-2', 'VB-3'],
      unblockedTickets: [],
      unblockedTasks: [],
      reblockedTickets: ['VB-2', 'VB-3'],
      reblockedTasks: ['VB-2.T1'],
    });

    // Reopening a done downstream ticket while upstream is still open
    const beforeReopenDownstream: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      {
        ticketKey: 'VB-2',
        status: 'done',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-2.T1', isDone: false }],
      },
    ];
    const afterReopenDownstream: BlockerMetaTicketInput[] = [
      beforeReopenDownstream[0]!,
      { ...beforeReopenDownstream[1]!, status: 'ready' },
    ];

    expect(diffProjectBlockerCascade(beforeReopenDownstream, afterReopenDownstream)).toEqual({
      affectedTicketKeys: ['VB-1', 'VB-2'],
      unblockedTickets: [],
      unblockedTasks: [],
      reblockedTickets: ['VB-2'],
      reblockedTasks: ['VB-2.T1'],
    });
  });

  it('excludes completed tickets and completed tasks from active unblocked and reblocked sets', () => {
    const before: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      {
        ticketKey: 'VB-2',
        status: 'done',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-2.T1', isDone: false }],
      },
      {
        ticketKey: 'VB-3',
        status: 'ready',
        tasks: [{ taskKey: 'VB-3.T1', isDone: true, blockedBy: ['VB-1'] }],
      },
      {
        ticketKey: 'VB-4',
        status: 'ready',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-4.T1', isDone: false, blockedBy: ['VB-1'] }],
      },
    ];

    // Upstream completes AND VB-4 itself is marked done -> VB-2/VB-4 and VB-3.T1/VB-4.T1 are excluded
    const afterComplete: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'done' },
      before[1]!,
      before[2]!,
      {
        ticketKey: 'VB-4',
        status: 'done',
        blockedBy: ['VB-1'],
        tasks: [{ taskKey: 'VB-4.T1', isDone: true, blockedBy: ['VB-1'] }],
      },
    ];

    expect(diffProjectBlockerCascade(before, afterComplete)).toEqual({
      affectedTicketKeys: ['VB-1', 'VB-4'],
      unblockedTickets: [],
      unblockedTasks: [],
      reblockedTickets: [],
      reblockedTasks: [],
    });

    // Upstream reopens from done -> done VB-2 and done VB-3.T1 stay excluded from reblocked sets
    const afterReopen: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'in_progress' },
      before[1]!,
      before[2]!,
    ];
    const doneUpstream: BlockerMetaTicketInput[] = [
      { ticketKey: 'VB-1', status: 'done' },
      before[1]!,
      before[2]!,
    ];

    expect(diffProjectBlockerCascade(doneUpstream, afterReopen)).toEqual({
      affectedTicketKeys: [],
      unblockedTickets: [],
      unblockedTasks: [],
      reblockedTickets: [],
      reblockedTasks: [],
    });
  });
});
