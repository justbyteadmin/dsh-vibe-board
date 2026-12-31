import { describe, expect, it } from 'vitest';
import {
  formatSprintDisplayLabel,
  isCompletedSprintStatus,
  partitionAndRankSprints,
  type SprintQueueItemInput,
} from '../src/index';

function makeSprint(
  overrides: Partial<SprintQueueItemInput> & Pick<SprintQueueItemInput, 'id' | 'name'>,
): SprintQueueItemInput {
  return {
    status: 'active',
    orderIndex: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('isCompletedSprintStatus', () => {
  it('returns false for active and planned statuses and true for completed and archived', () => {
    expect(isCompletedSprintStatus('active')).toBe(false);
    expect(isCompletedSprintStatus('planned')).toBe(false);
    expect(isCompletedSprintStatus('completed')).toBe(true);
    expect(isCompletedSprintStatus('archived')).toBe(true);
  });
});

describe('formatSprintDisplayLabel', () => {
  it('formats ranked open sprints with N. prefix and unranked open sprints as raw name', () => {
    const openSprint = makeSprint({ id: 's1', name: 'Sprint Alpha', status: 'active' });
    expect(formatSprintDisplayLabel(openSprint, 1)).toBe('1. Sprint Alpha');
    expect(formatSprintDisplayLabel(openSprint, 3.9)).toBe('3. Sprint Alpha');
    expect(formatSprintDisplayLabel(openSprint)).toBe('Sprint Alpha');
    expect(formatSprintDisplayLabel(openSprint, null)).toBe('Sprint Alpha');
    expect(formatSprintDisplayLabel(openSprint, 0)).toBe('Sprint Alpha');
  });

  it('formats completed and archived sprints with ✓ prefix and ignores any queueRank', () => {
    const completed = makeSprint({ id: 's2', name: 'Sprint Beta', status: 'completed' });
    const archived = makeSprint({ id: 's3', name: 'Sprint Gamma', status: 'archived' });
    expect(formatSprintDisplayLabel(completed)).toBe('✓ Sprint Beta');
    expect(formatSprintDisplayLabel(completed, 2)).toBe('✓ Sprint Beta');
    expect(formatSprintDisplayLabel(archived, 1)).toBe('✓ Sprint Gamma');
  });

  it('applies uniform prefixes on SPRINT 1 without special-casing', () => {
    const sprintOneOpen = makeSprint({ id: 's1', name: 'SPRINT 1', status: 'active' });
    const sprintOneDone = makeSprint({ id: 's1', name: 'SPRINT 1', status: 'completed' });
    expect(formatSprintDisplayLabel(sprintOneOpen, 1)).toBe('1. SPRINT 1');
    expect(formatSprintDisplayLabel(sprintOneDone)).toBe('✓ SPRINT 1');
  });
});

describe('partitionAndRankSprints', () => {
  it('returns empty collections for empty input', () => {
    const result = partitionAndRankSprints([]);
    expect(result.open).toEqual([]);
    expect(result.completed).toEqual([]);
    expect(result.all).toEqual([]);
    expect(result.byId.size).toBe(0);
  });

  it('partitions open (active/planned) and completed (completed/archived) with dynamic 1-based queue ranks', () => {
    const s1 = makeSprint({ id: 's1', name: 'SPRINT 1', status: 'active', orderIndex: 1 });
    const s2 = makeSprint({ id: 's2', name: 'Sprint Two', status: 'planned', orderIndex: 2 });
    const s3 = makeSprint({ id: 's3', name: 'Sprint Three', status: 'active', orderIndex: 3 });
    const s0Done = makeSprint({ id: 's0', name: 'Sprint Zero', status: 'completed', orderIndex: 0 });
    const sNegArch = makeSprint({ id: 's-1', name: 'Old Archive', status: 'archived', orderIndex: -1 });

    const initial = partitionAndRankSprints([s3, s0Done, s2, sNegArch, s1]);

    expect(initial.open.map((r) => ({ id: r.sprint.id, rank: r.queueRank, label: r.displayLabel }))).toEqual([
      { id: 's1', rank: 1, label: '1. SPRINT 1' },
      { id: 's2', rank: 2, label: '2. Sprint Two' },
      { id: 's3', rank: 3, label: '3. Sprint Three' },
    ]);
    expect(
      initial.completed.map((r) => ({ id: r.sprint.id, rank: r.queueRank, label: r.displayLabel })),
    ).toEqual([
      { id: 's0', rank: null, label: '✓ Sprint Zero' },
      { id: 's-1', rank: null, label: '✓ Old Archive' },
    ]);
    expect(initial.all.map((r) => r.sprint.id)).toEqual(['s1', 's2', 's3', 's0', 's-1']);
    expect(initial.byId.get('s1')?.displayLabel).toBe('1. SPRINT 1');
    expect(initial.byId.get('s0')?.displayLabel).toBe('✓ Sprint Zero');

    // Dynamic re-ranking when #1 transitions to completed
    const afterCompletion = partitionAndRankSprints([
      s3,
      s0Done,
      s2,
      sNegArch,
      { ...s1, status: 'completed' },
    ]);
    expect(
      afterCompletion.open.map((r) => ({ id: r.sprint.id, rank: r.queueRank, label: r.displayLabel })),
    ).toEqual([
      { id: 's2', rank: 1, label: '1. Sprint Two' },
      { id: 's3', rank: 2, label: '2. Sprint Three' },
    ]);
    expect(
      afterCompletion.completed.map((r) => ({
        id: r.sprint.id,
        rank: r.queueRank,
        label: r.displayLabel,
      })),
    ).toEqual([
      { id: 's1', rank: null, label: '✓ SPRINT 1' },
      { id: 's0', rank: null, label: '✓ Sprint Zero' },
      { id: 's-1', rank: null, label: '✓ Old Archive' },
    ]);
  });

  it('breaks equal orderIndex ties by createdAt ASC for open and DESC for completed, including omitted createdAt', () => {
    const openLater = makeSprint({
      id: 'open-later',
      name: 'Open Later',
      status: 'active',
      orderIndex: 1,
      createdAt: '2026-02-02T00:00:00.000Z',
    });
    const openEarlier = makeSprint({
      id: 'open-earlier',
      name: 'Open Earlier',
      status: 'planned',
      orderIndex: 1,
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    const openNoDate: SprintQueueItemInput = {
      id: 'open-nodate',
      name: 'Open No Date',
      status: 'active',
      orderIndex: 1,
    };

    const doneEarlier = makeSprint({
      id: 'done-earlier',
      name: 'Done Earlier',
      status: 'completed',
      orderIndex: 5,
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    const doneLater = makeSprint({
      id: 'done-later',
      name: 'Done Later',
      status: 'archived',
      orderIndex: 5,
      createdAt: '2026-02-02T00:00:00.000Z',
    });
    const doneNoDate: SprintQueueItemInput = {
      id: 'done-nodate',
      name: 'Done No Date',
      status: 'completed',
      orderIndex: 5,
    };

    const ranked = partitionAndRankSprints([
      openLater,
      doneEarlier,
      openNoDate,
      doneNoDate,
      openEarlier,
      doneLater,
    ]);

    expect(ranked.open.map((r) => r.sprint.id)).toEqual([
      'open-nodate',
      'open-earlier',
      'open-later',
    ]);
    expect(ranked.completed.map((r) => r.sprint.id)).toEqual([
      'done-later',
      'done-earlier',
      'done-nodate',
    ]);
  });

  it('does not mutate the input array or sprint.name', () => {
    const first = makeSprint({ id: 's1', name: 'Alpha', status: 'active', orderIndex: 2 });
    const second = makeSprint({ id: 's2', name: 'Beta', status: 'completed', orderIndex: 1 });
    const input = [first, second];
    const snapshot = input.map((s) => ({ ...s }));

    const result = partitionAndRankSprints(input);

    expect(input).toEqual(snapshot);
    expect(first.name).toBe('Alpha');
    expect(second.name).toBe('Beta');
    expect(result.byId.get('s1')?.sprint.name).toBe('Alpha');
    expect(result.byId.get('s2')?.sprint.name).toBe('Beta');
  });
});
