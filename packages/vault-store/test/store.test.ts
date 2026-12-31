import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ObsidianVaultStore, VaultStoreError } from '../src/store.js';

const HANDOFF = [
  '# Local vault sprint',
  '',
  '## Ticket 1: First ticket',
  'Priority: high',
  'Files: packages/vault-store/src/store.ts',
  'Precheck: npm install',
  'Verify: npm test',
  'Guard: no tmp files in vault',
  '',
  'Tasks:',
  '- [ ] Task A',
  '- [ ] Task B',
  '',
  '---',
  '',
  '## Ticket 2: Second ticket',
  'Blocked by: Ticket 1',
  '',
  'Tasks:',
  '- [ ] Task C',
  '',
].join('\n');

export interface Harness {
  root: string;
  vaultPath: string;
  stateDir: string;
  store: ObsidianVaultStore;
  projectId: string;
  slug: string;
}

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

export async function newStore(): Promise<{ root: string; vaultPath: string; stateDir: string; store: ObsidianVaultStore }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-store-test-'));
  cleanup.push(root);
  const vaultPath = path.join(root, 'vault');
  const stateDir = path.join(root, 'state');
  let tick = 0;
  const store = new ObsidianVaultStore({
    vaultPath,
    stateDir,
    now: () => new Date(Date.UTC(2025, 0, 1, 0, 0, tick++)).toISOString(),
  });
  await store.ensureInitialized();
  return { root, vaultPath, stateDir, store };
}

export async function seed(): Promise<Harness> {
  const base = await newStore();
  const project = await base.store.createProject({
    name: 'Demo Project',
    keyPrefix: 'VB',
    description: 'Vault-backed demo board',
  });
  const imported = await base.store.importHandoff({
    projectId: project.id,
    markdown: HANDOFF,
  });
  expect(imported.results).toHaveLength(2);
  return { ...base, projectId: project.id, slug: project.slug };
}

export function parseJsonResult(result: { content: Array<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]!.text);
}

export function ticketFile(h: Harness, ticketKey: string): string {
  return path.join(h.vaultPath, h.slug, 'Tickets', ticketKey + '.md');
}

export function projectFile(h: Harness): string {
  return path.join(h.vaultPath, h.slug, '_project.md');
}

describe('vault store bootstrap', () => {
  it('creates the vault overview base on ensureInitialized', async () => {
    const { store, vaultPath } = await newStore();
    await expect(fs.access(path.join(vaultPath, 'Board Overview.base'))).resolves.toBeUndefined();
    const health = await store.health();
    expect(health.ok).toBe(true);
    expect(health.exists).toBe(true);
    expect(health.conflictCount).toBe(0);
  });

  it('creates project folders, _project.md and Board.base', async () => {
    const h = await seed();
    const dir = path.join(h.vaultPath, h.slug);
    await expect(fs.access(path.join(dir, '_project.md'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(dir, 'Board.base'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(dir, 'Tickets'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(dir, 'Sprints'))).resolves.toBeUndefined();

    const base = await fs.readFile(path.join(dir, 'Board.base'), 'utf8');
    expect(base).toContain('vibeboard/ticket');
    expect(base).toContain('ticket_key');
  });

  it('does not overwrite existing projects on repeated ensureInitialized', async () => {
    const h = await seed();
    const before = await fs.readFile(projectFile(h), 'utf8');
    const second = await h.store.ensureInitialized();
    expect(second.projectCount).toBe(1);
    expect(second.overviewBaseWritten).toBe(false);
    expect(await fs.readFile(projectFile(h), 'utf8')).toBe(before);
  });
});

describe('import_handoff', () => {
  it('creates key-only ticket filenames and wikilink blockers', async () => {
    const h = await seed();

    await expect(fs.access(ticketFile(h, 'VB-1'))).resolves.toBeUndefined();
    await expect(fs.access(ticketFile(h, 'VB-2'))).resolves.toBeUndefined();

    const vb2 = await fs.readFile(ticketFile(h, 'VB-2'), 'utf8');
    expect(vb2).toContain('  - "[[VB-1]]"');

    const vb1 = await fs.readFile(ticketFile(h, 'VB-1'), 'utf8');
    expect(vb1).toContain('ticket_key: VB-1');
    expect(vb1).toContain('vibeboard/ticket');
    expect(vb1).toContain('vibeboard/VB');
    expect(vb1).toContain('## Precheck');
    expect(vb1).toContain('npm install');
    expect(vb1).toContain('- [ ] **VB-1.T1**: Task A');

    const parsed = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in parsed)) throw new Error('expected snapshot');
    expect(parsed.tickets.map((t) => t.ticketKey)).toEqual(['VB-1', 'VB-2']);
    const second = parsed.tickets.find((t) => t.ticketKey === 'VB-2')!;
    expect(second.blockedBy).toEqual(['VB-1']);
    expect(second.isBlocked).toBe(true);
    expect(parsed.sprints).toHaveLength(1);
    expect(parsed.sprints[0]!.name).toBe('SPRINT 1');
    expect(parsed.sprints[0]!.goal).toBe('Local vault sprint');
  });

  it('upserts existing tickets by title within the sprint without duplicating tasks', async () => {
    const h = await seed();
    const before = parseJsonResult(
      await h.store.executeMcpTool('list_tasks', { projectId: h.projectId }),
    ) as { tasks: unknown[] };
    expect(before.tasks).toHaveLength(3);

    const result = await h.store.executeMcpTool('import_handoff', {
      projectId: h.projectId,
      markdown: HANDOFF,
    });
    expect(result.isError).toBeFalsy();
    const payload = parseJsonResult(result) as {
      count: number;
      source: string;
      tickets: Array<{ action: string; ticketKey: string; taskCount: number }>;
    };
    expect(payload.source).toBe('mcp_push');
    expect(payload.count).toBe(2);
    expect(payload.tickets.every((t) => t.action === 'upserted')).toBe(true);
    expect(payload.tickets.map((t) => t.ticketKey)).toEqual(['VB-1', 'VB-2']);

    const after = parseJsonResult(
      await h.store.executeMcpTool('list_tasks', { projectId: h.projectId }),
    ) as { tasks: unknown[] };
    expect(after.tasks).toHaveLength(3);
  });

  it('self-heals ticket numbering when the project counter rolls back', async () => {
    const h = await seed();

    const raw = await fs.readFile(projectFile(h), 'utf8');
    expect(raw).toContain('next_ticket_number: 3');
    await fs.writeFile(projectFile(h), raw.replace('next_ticket_number: 3', 'next_ticket_number: 1'), 'utf8');

    const imported = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: '## Ticket 3: Third ticket\n\nTasks:\n- [ ] Task D\n',
    });
    expect(imported.results).toHaveLength(1);
    expect(imported.results[0]!.action).toBe('created');
    expect(imported.results[0]!.ticket.ticketKey).toBe('VB-3');

    const board = await h.store.getBoard({ projectId: h.projectId });
    if ('tickets' in board) {
      expect(board.tickets.map((t) => t.ticketKey).sort()).toEqual(['VB-1', 'VB-2', 'VB-3']);
    }

    const counter = await fs.readFile(projectFile(h), 'utf8');
    expect(counter).toContain('next_ticket_number: 4');
  });
});

describe('get_board', () => {
  it('returns the snapshot, logs and conflicts', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.slug, includeLogs: true });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.project.name).toBe('Demo Project');
    expect(board.tickets).toHaveLength(2);
    expect(board.logs.length).toBeGreaterThanOrEqual(2);
    expect(board.conflicts).toEqual([]);
  });

  it('short-circuits to { unchanged: true } when ifVersion matches', async () => {
    const h = await seed();
    const first = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in first)) throw new Error('expected snapshot');

    const second = await h.store.executeMcpTool('get_board', {
      projectId: h.projectId,
      ifVersion: first.version,
    });
    expect(second.isError).toBeFalsy();
    expect(parseJsonResult(second)).toEqual({ unchanged: true, version: first.version });

    await h.store.addTask({ ticketKey: 'VB-1', title: 'Task Z' });
    const third = await h.store.getBoard({ projectId: h.projectId, ifVersion: first.version });
    expect('tickets' in third).toBe(true);
  });

  it('reports Google Drive conflict copies but ignores them when indexing', async () => {
    const h = await seed();
    const duplicate = path.join(h.vaultPath, h.slug, 'Tickets', 'VB-1 (1).md');
    await fs.writeFile(duplicate, await fs.readFile(ticketFile(h, 'VB-1'), 'utf8'), 'utf8');

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets).toHaveLength(2);
    expect(board.conflicts).toEqual([h.slug + '/Tickets/VB-1 (1).md']);
  });
});

describe('update_task', () => {
  it('rejects blocked transitions with UPSTREAM_BLOCKED unless forceOverride is set', async () => {
    const h = await seed();

    const blocked = await h.store.executeMcpTool('update_task', {
      ticketKey: 'VB-2',
      status: 'in_progress',
    });
    expect(blocked.isError).toBe(true);
    const payload = parseJsonResult(blocked) as { code: string; unresolvedBlockers: string[] };
    expect(payload.code).toBe('UPSTREAM_BLOCKED');
    expect(payload.unresolvedBlockers).toEqual(['VB-1']);

    await expect(h.store.updateTask({ ticketKey: 'VB-2', status: 'in_progress' })).rejects.toBeInstanceOf(
      VaultStoreError,
    );

    const forced = await h.store.executeMcpTool('update_task', {
      ticketKey: 'VB-2',
      status: 'in_progress',
      forceOverride: true,
    });
    expect(forced.isError).toBeFalsy();
    const ok = parseJsonResult(forced) as { status: string };
    expect(ok.status).toBe('in_progress');
  });

  it('claims, completes tasks and appends logs', async () => {
    const h = await seed();

    const claim = await h.store.updateTask({ ticketKey: 'VB-1', claim: true }, 'agent:antigravity');
    expect(claim.claimedBy).toBe('agent:antigravity');
    expect(claim.logCount).toBeGreaterThanOrEqual(1);

    const done = await h.store.updateTask(
      { ticketKey: 'VB-1', taskKey: 'VB-1.T1', isDone: true, handoffDelta: 'Delta from antigravity' },
      'agent:antigravity',
    );
    expect(done.taskKey).toBe('VB-1.T1');
    expect(done.isDone).toBe(true);

    const note = await fs.readFile(ticketFile(h, 'VB-1'), 'utf8');
    expect(note).toContain('- [x] **VB-1.T1**: Task A');
    expect(note).toContain('  > Handoff Delta:');
    expect(note).toContain('Delta from antigravity');
    expect(note).toContain('<!-- vb:log');
  });

  it('unblocks downstream tickets when the blocker reaches done', async () => {
    const h = await seed();
    const res = await h.store.updateTask({ ticketKey: 'VB-1', status: 'done' }, 'agent:antigravity');
    expect(res.unblockedTickets).toContain('VB-2');
  });

  it('reports reblocked tickets when a done blocker is reopened', async () => {
    const h = await seed();
    await h.store.updateTask({ ticketKey: 'VB-1', status: 'done' }, 'agent:antigravity');
    const reopened = await h.store.updateTask({ ticketKey: 'VB-1', status: 'in_progress' }, 'agent:antigravity');
    expect(reopened.reblockedTickets).toContain('VB-2');
  });

  it('preserves manual ## Notes and custom sections across updates', async () => {
    const h = await seed();
    const notePath = ticketFile(h, 'VB-1');
    let raw = await fs.readFile(notePath, 'utf8');
    raw = raw.replace('_Scratch space — edits here are preserved verbatim by VibeBoard._', 'Hand-written notes\n\n- keep me');
    raw += '\n## Design Ideas\n\nOnly add retry on EBUSY.\n';
    await fs.writeFile(notePath, raw, 'utf8');

    await h.store.updateTask({ ticketKey: 'VB-1', comment: 'progress update' }, 'agent:antigravity');

    const after = await fs.readFile(notePath, 'utf8');
    expect(after).toContain('Hand-written notes');
    expect(after).toContain('- keep me');
    expect(after).toContain('## Design Ideas');
    expect(after).toContain('Only add retry on EBUSY.');
    expect(after).toContain('progress update');
  });
});
