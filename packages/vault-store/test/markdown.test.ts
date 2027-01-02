import { describe, expect, it } from 'vitest';
import type { Ticket, TicketLog } from '@vibeboard/shared';
import {
  NOTES_PLACEHOLDER,
  fromWikilink,
  parseProjectNote,
  parseSprintNote,
  parseTicketNote,
  serializeProjectNote,
  serializeSprintNote,
  serializeTicketNote,
  toWikilink,
} from '../src/markdown.js';
import { parseFrontmatter, serializeFrontmatter } from '../src/yaml.js';

const FROZEN = '2025-01-02T03:04:05.678Z';

function baseTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'tkt_1',
    projectId: 'proj_1',
    sprintId: 'sprint_1',
    ticketKey: 'VB-12',
    title: 'Add vault backend',
    type: 'feature',
    priority: 'high',
    status: 'in_progress',
    position: 3,
    claimedBy: 'agent:antigravity',
    source: 'mcp',
    sourceHarness: 'antigravity',
    blockedBy: ['VB-11'],
    externalBlockers: [],
    blocks: [],
    isBlocker: false,
    isBlocked: true,
    files: ['packages/vault-store/src/store.ts'],
    precheck: 'Run npm install first',
    contracts: ['Store exposes executeMcpTool'],
    verify: 'npm test',
    guard: 'Never write .tmp files into the vault',
    notes: 'Human scratch notes',
    tasks: [
      {
        id: 'tkt_1_task_VB-12.T1',
        ticketId: 'tkt_1',
        taskKey: 'VB-12.T1',
        orderIndex: 0,
        title: 'Scaffold package',
        isDone: true,
        blockedBy: [],
        handoffDelta: 'Keep the YAML writer deterministic.\nSecond line.',
        completedAt: FROZEN,
      },
      {
        id: 'tkt_1_task_VB-12.T2',
        ticketId: 'tkt_1',
        taskKey: 'VB-12.T2',
        orderIndex: 1,
        title: 'Write tests',
        isDone: false,
        blockedBy: ['VB-11'],
      },
    ],
    createdAt: FROZEN,
    updatedAt: FROZEN,
    ...overrides,
  };
}

function baseLog(overrides: Partial<TicketLog> = {}): TicketLog {
  return {
    id: 'log_1',
    ticketId: 'tkt_1',
    ticketKey: 'VB-12',
    actor: 'agent:antigravity',
    kind: 'status_change',
    message: 'Moved VB-12 from ready to in_progress',
    metadata: { from: 'ready', to: 'in_progress' },
    createdAt: FROZEN,
    ...overrides,
  };
}

describe('yaml frontmatter', () => {
  it('serializes deterministic key order with LF endings', () => {
    const out = serializeFrontmatter(
      { z: 'last', a: 1, m: ['x', 'y'], empty: [] },
      ['a', 'm', 'empty'],
    );
    expect(out).toBe('---\na: 1\nm:\n  - x\n  - "y"\nempty: []\nz: last\n---\n');
    expect(out.includes('\r')).toBe(false);
  });

  it('quotes ambiguous scalars and round-trips strings with colons', () => {
    const raw = serializeFrontmatter({ note: 'hello: world', flag: 'true', num: '12' });
    const parsed = parseFrontmatter(raw + 'body');
    expect(parsed.data['note']).toBe('hello: world');
    expect(parsed.data['flag']).toBe('true');
    expect(parsed.data['num']).toBe('12');
    expect(parsed.body).toBe('body');
  });

  it('parses notes without frontmatter as plain bodies', () => {
    const parsed = parseFrontmatter('# Title\n\nbody');
    expect(parsed.hadFrontmatter).toBe(false);
    expect(parsed.data).toEqual({});
    expect(parsed.body).toBe('# Title\n\nbody');
  });

  it('serializes empty arrays as [] and parses them back', () => {
    const raw = serializeFrontmatter({ tags: [] });
    expect(raw).toContain('tags: []');
    expect(parseFrontmatter(raw).data['tags']).toEqual([]);
  });

  it('serializes booleans, numbers and nulls', () => {
    const raw = serializeFrontmatter({ b: true, f: false, n: 42, z: null });
    const parsed = parseFrontmatter(raw).data;
    expect(parsed['b']).toBe(true);
    expect(parsed['f']).toBe(false);
    expect(parsed['n']).toBe(42);
    expect(parsed['z']).toBeNull();
  });
});

describe('wikilink helpers', () => {
  it('converts ticket keys to and from Obsidian wikilinks', () => {
    expect(toWikilink('VB-11')).toBe('[[VB-11]]');
    expect(toWikilink('[[VB-11]]')).toBe('[[VB-11]]');
    expect(fromWikilink('[[VB-11]]')).toBe('VB-11');
    expect(fromWikilink('VB-11')).toBe('VB-11');
    expect(fromWikilink('[[VB-11|Blocked task]]')).toBe('VB-11');
  });
});

describe('project note round-trip', () => {
  it('serializes and parses project metadata', () => {
    const note = serializeProjectNote({
      id: 'proj_1',
      slug: 'vibe-board-studio',
      name: 'VibeBoard Studio',
      keyPrefix: 'VB',
      description: 'Local Obsidian vault board',
      repoPath: 'C:/demo/vibe-board-studio',
      nextTicketNumber: 13,
      boardVersion: 7,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    });

    expect(note).toContain('# VibeBoard Studio');
    expect(note).toContain('[[Board.base]]');
    expect(note.includes('\r')).toBe(false);

    expect(parseProjectNote(note)).toEqual({
      id: 'proj_1',
      slug: 'vibe-board-studio',
      name: 'VibeBoard Studio',
      keyPrefix: 'VB',
      description: 'Local Obsidian vault board',
      repoPath: 'C:/demo/vibe-board-studio',
      nextTicketNumber: 13,
      boardVersion: 7,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    });
  });

  it('round-trips through serialization twice with no drift', () => {
    const data = {
      id: 'proj_1',
      slug: 'p',
      name: 'Project',
      keyPrefix: 'VB',
      nextTicketNumber: 1,
      boardVersion: 0,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    };
    const first = serializeProjectNote(data);
    const second = serializeProjectNote(parseProjectNote(first)!);
    expect(second).toBe(first);
  });
});

describe('sprint note round-trip', () => {
  it('serializes and parses sprint metadata and goal', () => {
    const note = serializeSprintNote({
      id: 'sprint_1',
      projectId: 'proj_1',
      name: 'SPRINT 1',
      goal: 'Ship local vault backend',
      status: 'active',
      orderIndex: 1,
      startedAt: FROZEN,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    });

    expect(note).toContain('# SPRINT 1');
    const parsed = parseSprintNote(note);
    expect(parsed?.name).toBe('SPRINT 1');
    expect(parsed?.goal).toBe('Ship local vault backend');
    expect(parsed?.status).toBe('active');
    expect(parsed?.orderIndex).toBe(1);
    expect(parsed?.startedAt).toBe(FROZEN);
  });
});

describe('ticket note round-trip', () => {
  it('writes wikilink blockers and parses them back to bare keys', () => {
    const ticket = baseTicket();
    const note = serializeTicketNote(ticket, [], {});

    expect(note).toContain('  - "[[VB-11]]"');
    expect(note).toContain('# VB-12: Add vault backend');

    const parsed = parseTicketNote(note);
    expect(parsed).not.toBeNull();
    expect(parsed!.ticket.blockedBy).toEqual(['VB-11']);
  });

  it('round-trips tasks including checkbox state, order and handoff deltas', () => {
    const ticket = baseTicket();
    const note = serializeTicketNote(ticket, [], {});
    const parsed = parseTicketNote(note)!.ticket;

    expect(parsed.tasks).toHaveLength(2);
    const t1 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T1')!;
    const t2 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T2')!;

    expect(t1.isDone).toBe(true);
    expect(t1.title).toBe('Scaffold package');
    expect(t1.orderIndex).toBe(0);
    expect(t1.completedAt).toBe(FROZEN);
    expect(t1.handoffDelta).toBe('Keep the YAML writer deterministic.\nSecond line.');

    expect(t2.isDone).toBe(false);
    expect(t2.orderIndex).toBe(1);
    expect(t2.blockedBy).toEqual(['VB-11']);

    expect(note).toContain('- [x] **VB-12.T1**: Scaffold package');
    expect(note).toContain('  > Handoff Delta:');
  });

  it('round-trips task-scoped Verify lines before handoff deltas', () => {
    const ticket = baseTicket();
    ticket.tasks[0]!.verify = 'npm test -- one\nnpm run lint -- one';
    ticket.tasks[1]!.verify = 'npm test -- two';

    const note = serializeTicketNote(ticket, [], {});
    expect(note).toContain('  Verify: npm test -- one\n  Verify: npm run lint -- one');

    const parsed = parseTicketNote(note)!.ticket;
    const t1 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T1')!;
    const t2 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T2')!;
    expect(t1.verify).toBe('npm test -- one\nnpm run lint -- one');
    expect(t1.handoffDelta).toBe('Keep the YAML writer deterministic.\nSecond line.');
    expect(t2.verify).toBe('npm test -- two');
  });

  it('round-trips verifier verdict fields on tasks', () => {
    const ticket = baseTicket();
    const evidence = 'Verified: npm test passed\nwith "quotes" and --> arrow';
    ticket.tasks[0]!.verifiedBy = 'agent:reviewer';
    ticket.tasks[0]!.verifyVerdict = 'pass';
    ticket.tasks[0]!.verifyEvidence = evidence;

    const note = serializeTicketNote(ticket, [], {});
    expect(note).toContain('verdict="pass"');
    expect(note).toContain('verified_by="agent:reviewer"');

    const parsed = parseTicketNote(note)!.ticket;
    const t1 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T1')!;
    expect(t1.verifiedBy).toBe('agent:reviewer');
    expect(t1.verifyVerdict).toBe('pass');
    expect(t1.verifyEvidence).toBe(evidence);
    // verdict fields must not disturb the handoff-delta blockquote
    expect(t1.handoffDelta).toBe('Keep the YAML writer deterministic.\nSecond line.');

    const t2 = parsed.tasks.find((t) => t.taskKey === 'VB-12.T2')!;
    expect(t2.verifiedBy).toBeUndefined();
    expect(t2.verifyVerdict).toBeUndefined();
    expect(t2.verifyEvidence).toBeUndefined();
  });

  it('omits verdict attributes entirely for tasks without verdicts', () => {
    const note = serializeTicketNote(baseTicket(), [], {});
    expect(note).not.toContain('verdict=');
    expect(note).not.toContain('verified_by=');
    expect(note).not.toContain('evidence=');
  });

  it('round-trips activity log entries with metadata', () => {
    const ticket = baseTicket();
    const log = baseLog();
    const note = serializeTicketNote(ticket, [log], {});
    expect(note).toContain('<!-- vb:log');

    const parsedLogs = parseTicketNote(note)!.logs;
    expect(parsedLogs).toHaveLength(1);
    expect(parsedLogs[0]!.id).toBe(log.id);
    expect(parsedLogs[0]!.kind).toBe('status_change');
    expect(parsedLogs[0]!.actor).toBe('agent:antigravity');
    expect(parsedLogs[0]!.message).toBe(log.message);
    expect(parsedLogs[0]!.createdAt).toBe(FROZEN);
  });

  it('preserves pr URLs from comment logs', () => {
    const ticket = baseTicket();
    const log = baseLog({
      kind: 'comment',
      message: 'Linked PR: https://example.test/pr/9',
      metadata: { prUrl: 'https://example.test/pr/9' },
    });
    const note = serializeTicketNote(ticket, [log], {});
    expect(note).toContain('pr_url="https://example.test/pr/9"');
    const parsedLogs = parseTicketNote(note)!.logs;
    expect(parsedLogs[0]!.metadata?.['prUrl']).toBe('https://example.test/pr/9');
  });

  it('preserves manual Obsidian edits in the ## Notes section verbatim', () => {
    const ticket = baseTicket();
    const note = serializeTicketNote(ticket, [], {});
    const edited = note.replace(
      ticket.notes!,
      'I rewrote this by hand in Obsidian.\n\n- bullet one\n- bullet two',
    );

    const parsed = parseTicketNote(edited)!.ticket;
    expect(parsed.notes).toBe('I rewrote this by hand in Obsidian.\n\n- bullet one\n- bullet two');

    const reserialized = serializeTicketNote(parsed, [], { notes: parsed.notes });
    expect(reserialized).toContain('I rewrote this by hand in Obsidian.');
    expect(reserialized).not.toContain(NOTES_PLACEHOLDER);
  });

  it('preserves unknown custom sections added by the human', () => {
    const ticket = baseTicket();
    let note = serializeTicketNote(ticket, [], {});
    note += '\n## Design Ideas\n\nMaybe use SQLite locally?\n\n## Open Questions\n\n- Sync conflicts?\n';

    const parsed = parseTicketNote(note)!;
    expect(parsed.customSections).toEqual([
      { heading: 'Design Ideas', body: 'Maybe use SQLite locally?' },
      { heading: 'Open Questions', body: '- Sync conflicts?' },
    ]);

    const reserialized = serializeTicketNote(parsed.ticket, parsed.logs, {
      customSections: parsed.customSections,
      notes: parsed.ticket.notes,
    });
    expect(reserialized).toContain('## Design Ideas');
    expect(reserialized).toContain('Maybe use SQLite locally?');
    expect(reserialized).toContain('## Open Questions');
  });

  it('treats the default Notes placeholder as absent', () => {
    const ticket = baseTicket({ notes: undefined });
    const note = serializeTicketNote(ticket, [], {});
    expect(note).toContain(NOTES_PLACEHOLDER);
    expect(parseTicketNote(note)!.ticket.notes).toBeUndefined();
  });

  it('round-trips external blockers and source fields', () => {
    const ticket = baseTicket({ blockedBy: [], externalBlockers: ['vendor API key'] });
    const parsed = parseTicketNote(serializeTicketNote(ticket, [], {}))!.ticket;
    expect(parsed.externalBlockers).toEqual(['vendor API key']);
    expect(parsed.source).toBe('mcp');
    expect(parsed.sourceHarness).toBe('antigravity');
    expect(parsed.status).toBe('in_progress');
    expect(parsed.priority).toBe('high');
    expect(parsed.claimedBy).toBe('agent:antigravity');
  });

  it('writes tag list with project prefix tag', () => {
    const note = serializeTicketNote(baseTicket(), [], {});
    expect(note).toContain('vibeboard/ticket');
    expect(note).toContain('vibeboard/VB');
  });
});
