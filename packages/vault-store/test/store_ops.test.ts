import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES, ObsidianVaultStore } from '../src/store.js';

const HANDOFF = [
  '# Local vault sprint',
  '',
  '## Ticket 1: First ticket',
  'Priority: high',
  'Verify: npm test',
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

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

interface Ctx {
  root: string;
  vaultPath: string;
  stateDir: string;
  store: ObsidianVaultStore;
  projectId: string;
  slug: string;
}

async function seed(handoffMarkdown: string = HANDOFF): Promise<Ctx> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vb-ops-test-'));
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
  const project = await store.createProject({ name: 'Demo Project', keyPrefix: 'VB' });
  await store.importHandoff({ projectId: project.id, markdown: handoffMarkdown });
  return { root, vaultPath, stateDir, store, projectId: project.id, slug: project.slug };
}

function json(result: { content: Array<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]!.text);
}

function projectFile(h: Ctx): string {
  return path.join(h.vaultPath, h.slug, '_project.md');
}

async function listBackupFiles(h: Ctx): Promise<string[]> {
  const root = path.join(h.stateDir, 'backups');
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else found.push(full);
    }
  }
  await walk(root);
  return found.sort();
}

describe('tool surface', () => {
  it('exposes exactly the 14 MCP tool names', () => {
    expect([...MCP_TOOL_NAMES].sort()).toEqual([
      'add_task',
      'complete_sprint',
      'delete_task',
      'delete_ticket',
      'flag_blocker',
      'get_board',
      'get_ticket_spec',
      'import_handoff',
      'list_projects',
      'list_tasks',
      'rename_project',
      'rename_sprint',
      'unflag_blocker',
      'update_task',
    ]);
  });

  it('returns a validation error for unknown tools', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('nope', {});
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('list_projects', () => {
  it('lists project summaries including keyPrefix', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('list_projects', {});
    const payload = json(res) as { projects: Array<{ id: string; slug: string; keyPrefix: string; name: string }> };
    expect(payload.projects).toHaveLength(1);
    expect(payload.projects[0]!.id).toBe(h.projectId);
    expect(payload.projects[0]!.keyPrefix).toBe('VB');
    expect(payload.projects[0]!.name).toBe('Demo Project');
  });
});

describe('list_tasks', () => {
  it('returns slim task summaries with filters', async () => {
    const h = await seed();

    const all = json(await h.store.executeMcpTool('list_tasks', { projectId: h.projectId })) as {
      tasks: Array<{ taskKey: string; ticketKey: string; isDone: boolean; isBlocked: boolean }>;
    };
    expect(all.tasks.map((t) => t.taskKey)).toEqual(['VB-1.T1', 'VB-1.T2', 'VB-2.T1']);
    expect(all.tasks[2]!.isBlocked).toBe(true);

    const onlyVb1 = json(
      await h.store.executeMcpTool('list_tasks', { projectId: h.projectId, ticketKey: 'VB-1' }),
    ) as { tasks: Array<{ taskKey: string }> };
    expect(onlyVb1.tasks.map((t) => t.taskKey)).toEqual(['VB-1.T1', 'VB-1.T2']);

    const paged = json(
      await h.store.executeMcpTool('list_tasks', { projectId: h.projectId, limit: 1, offset: 1 }),
    ) as { tasks: Array<{ taskKey: string }> };
    expect(paged.tasks.map((t) => t.taskKey)).toEqual(['VB-1.T2']);

    const noneDone = json(
      await h.store.executeMcpTool('list_tasks', { projectId: h.projectId, isDone: true }),
    ) as { tasks: unknown[] };
    expect(noneDone.tasks).toHaveLength(0);
  });
});

describe('get_ticket_spec', () => {
  it('hydrates a task prompt with sprint invariants and blocker warning', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('get_ticket_spec', { taskKey: 'VB-2.T1' });
    expect(res.isError).toBeFalsy();

    const structured = res.structuredContent!;
    expect(structured['ticketKey']).toBe('VB-2');
    expect(structured['taskKey']).toBe('VB-2.T1');
    expect(structured['isBlocked']).toBe(true);
    expect(structured['canPullToChat']).toBe(false);
    expect(structured['unresolvedBlockers']).toEqual(['VB-1']);
    expect(structured['ticketLevelBlockers']).toEqual(['VB-1']);

    const prompt = res.content[0]!.text;
    expect(prompt).toContain('VibeBoard Ref: VB-2 / VB-2.T1');
    expect(prompt).toContain('WARNING: BLOCKED BY VB-1');
    expect(prompt).toContain('Sprint Invariants: SPRINT 1 — Local vault sprint');
    expect(prompt).toContain('Task: VB-2.T1 — Task C');
  });

  it('hydrates a ticket-level spec with all tasks listed', async () => {
    const h = await seed();
    const spec = await h.store.getTicketSpec({ ticketKey: 'VB-1' });
    expect(spec.prompt).toContain('VibeBoard Ref: VB-1');
    expect(spec.prompt).toContain('- [ ] VB-1.T1 — Task A');
    expect(spec.structuredContent['isBlocked']).toBe(false);
    expect(spec.structuredContent['canPullToChat']).toBe(true);
  });

  it('includes upstream handoff deltas in the prompt', async () => {
    const h = await seed();
    await h.store.updateTask(
      { ticketKey: 'VB-1', taskKey: 'VB-1.T1', handoffDelta: 'Use zod strict schemas.' },
      'agent:antigravity',
    );
    const imported = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: '## Ticket 3: Third ticket\n\nTasks:\n- [ ] Task D (blocked by: VB-1.T1)\n',
    });
    const ticketKey = imported.results[0]!.ticket.ticketKey;
    const spec = await h.store.getTicketSpec({ taskKey: ticketKey + '.T1' });
    expect(spec.prompt).toContain('Upstream Handoff Deltas:');
    expect(spec.prompt).toContain('Use zod strict schemas.');
    expect(spec.structuredContent['isBlocked']).toBe(true);
  });

  it('hydrates task Verify separately from the ticket final gate', async () => {
    const h = await seed([
      'Ticket 1: Scoped checks',
      'Verify: npm run check',
      'Tasks:',
      '- [ ] First task',
      '  Verify: npm test -- first',
      '- [ ] Second task',
      '  Verify: npm test -- second',
      '',
    ].join('\n'));
    const spec = await h.store.getTicketSpec({ taskKey: 'VB-1.T1' });
    expect(spec.prompt).toContain('Task Verify: npm test -- first');
    expect(spec.prompt).toContain('- Ticket Verify (final gate): npm run check');
  });

  it('stores, updates, and clears task Verify on handoff import', async () => {
    const h = await seed();
    const first = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: [
        'Ticket 1: First ticket',
        'Verify: npm test',
        'Tasks:',
        '- [ ] Task A',
        '  Verify: npm test -- task-a',
        '- [ ] Task B',
        '  Verify: npm test -- task-b',
        '',
      ].join('\n'),
    });
    const imported = first.results.find((row) => row.ticket.title === 'First ticket')!.ticket;
    expect(imported.tasks.find((task) => task.title === 'Task A')!.verify).toBe('npm test -- task-a');
    expect(imported.tasks.find((task) => task.title === 'Task B')!.verify).toBe('npm test -- task-b');

    const second = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: [
        'Ticket 1: First ticket',
        'Verify: npm test',
        'Tasks:',
        '- [ ] Task A',
        '  Verify: npm test -- task-a-v2',
        '- [ ] Task B',
        '',
      ].join('\n'),
    });
    const updated = second.results.find((row) => row.ticket.title === 'First ticket')!.ticket;
    expect(updated.tasks.find((task) => task.title === 'Task A')!.verify).toBe('npm test -- task-a-v2');
    expect(updated.tasks.find((task) => task.title === 'Task B')!.verify).toBeUndefined();
  });

  it('returns NOT_FOUND for a missing ticket', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('get_ticket_spec', { ticketKey: 'VB-99' });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('flag_blocker / unflag_blocker', () => {
  it('is idempotent and unlinks an existing dependency', async () => {
    const h = await seed();
    const again = await h.store.flagBlocker({ ticketKey: 'VB-2', blockedByTicketKey: 'VB-1' });
    expect(again.alreadyLinked).toBe(true);

    const unlinked = await h.store.unflagBlocker({ ticketKey: 'VB-2', blockedByTicketKey: 'VB-1' });
    expect(unlinked.unlinked).toBe(true);

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets.find((t) => t.ticketKey === 'VB-2')!.blockedBy).toEqual([]);

    const missing = await h.store.executeMcpTool('unflag_blocker', {
      ticketKey: 'VB-2',
      blockedByTicketKey: 'VB-1',
    });
    expect(missing.isError).toBe(true);
    expect((json(missing) as { code: string }).code).toBe('NOT_FOUND');
  });

  it('detects dependency cycles', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('flag_blocker', {
      ticketKey: 'VB-1',
      blockedByTicketKey: 'VB-2',
    });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('CYCLE_DETECTED');

    const self = await h.store.executeMcpTool('flag_blocker', {
      ticketKey: 'VB-1',
      blockedByTicketKey: 'VB-1',
    });
    expect(self.isError).toBe(true);
    expect((json(self) as { code: string }).code).toBe('CYCLE_DETECTED');
  });

  it('rejects cross-project blockers', async () => {
    const h = await seed();
    const other = await h.store.createProject({ name: 'Other Project', keyPrefix: 'OT' });
    await h.store.importHandoff({
      projectId: other.id,
      markdown: '## Ticket 1: Other ticket\n\nTasks:\n- [ ] Task X\n',
    });

    const res = await h.store.executeMcpTool('flag_blocker', {
      ticketKey: 'VB-1',
      blockedByTicketKey: 'OT-1',
    });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('NOT_FOUND');
  });
});

describe('add_task', () => {
  it('appends the next task slot and bumps the board version', async () => {
    const h = await seed();
    const before = await h.store.getBoard({ projectId: h.projectId });
    if (!('version' in before)) throw new Error('expected snapshot');

    const res = json(await h.store.executeMcpTool('add_task', { ticketKey: 'VB-1', title: 'Task new' })) as {
      created: boolean;
      ticketKey: string;
      task: { taskKey: string; title: string; isDone: boolean };
    };
    expect(res.created).toBe(true);
    expect(res.task.taskKey).toBe('VB-1.T3');
    expect(res.task.title).toBe('Task new');

    const after = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in after)) throw new Error('expected snapshot');
    expect(after.version).toBe(before.version + 1);
    expect(after.tickets.find((t) => t.ticketKey === 'VB-1')!.tasks).toHaveLength(3);
  });
});

describe('sprints', () => {
  it('completes the active sprint without touching tickets', async () => {
    const h = await seed();
    const boardBefore = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in boardBefore)) throw new Error('expected snapshot');
    const sprintId = boardBefore.sprints[0]!.id;

    const res = json(
      await h.store.executeMcpTool('complete_sprint', { projectId: h.projectId, sprintId }),
    ) as { completedSprint: { status: string; endedAt?: string } };
    expect(res.completedSprint.status).toBe('completed');
    expect(res.completedSprint.endedAt).toBeTruthy();

    const boardAfter = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in boardAfter)) throw new Error('expected snapshot');
    expect(boardAfter.tickets).toHaveLength(2);
    expect(boardAfter.tickets.every((t) => t.sprintId === sprintId)).toBe(true);

    const again = await h.store.executeMcpTool('complete_sprint', { projectId: h.projectId, sprintId });
    expect(again.isError).toBe(true);
    expect((json(again) as { code: string }).code).toBe('SPRINT_ALREADY_COMPLETED');
  });

  it('rejects completing an archived sprint', async () => {
    const h = await seed();
    const archived = await h.store.createSprint({ projectId: h.projectId, name: 'Archived Sprint', status: 'archived' });
    const res = await h.store.executeMcpTool('complete_sprint', { projectId: h.projectId, sprintId: archived.sprint.id });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('SPRINT_ALREADY_COMPLETED');
  });

  it('renames a sprint and rejects duplicate names', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in board)) throw new Error('expected snapshot');
    const sprintId = board.sprints[0]!.id;

    const renamed = json(
      await h.store.executeMcpTool('rename_sprint', {
        projectId: h.projectId,
        sprintId,
        name: 'Alpha Sprint',
      }),
    ) as { sprint: { name: string } };
    expect(renamed.sprint.name).toBe('Alpha Sprint');

    const second = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: '## Ticket 9: Ninth ticket\n\nTasks:\n- [ ] Task\n',
      sprintName: 'Beta Sprint',
    });
    expect(second.sprint?.name).toBe('Beta Sprint');

    const dupe = await h.store.executeMcpTool('rename_sprint', {
      projectId: h.projectId,
      sprintId,
      name: 'Beta Sprint',
    });
    expect(dupe.isError).toBe(true);
    expect((json(dupe) as { code: string }).code).toBe('CONFLICT');
  });

  it('refuses to delete a non-empty sprint unless a ticket action is given', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in board)) throw new Error('expected snapshot');
    const sprintId = board.sprints[0]!.id;

    await expect(
      h.store.deleteSprint({ projectId: h.projectId, sprintId }),
    ).rejects.toMatchObject({ code: 'SPRINT_NOT_EMPTY' });

    const mismatch = await h.store
      .deleteSprint({ projectId: h.projectId, sprintId, ticketAction: 'delete_tickets', confirmName: 'nope' })
      .catch((err) => err);
    expect(mismatch.code).toBe('CONFIRM_NAME_MISMATCH');
  });

  it('moves tickets to backlog when deleting with move_to_backlog', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in board)) throw new Error('expected snapshot');
    const sprintId = board.sprints[0]!.id;

    const res = await h.store.deleteSprint({
      projectId: h.projectId,
      sprintId,
      ticketAction: 'move_to_backlog',
    });
    expect(res.deleted).toBe(true);
    expect(res.unassignedTicketIds).toHaveLength(2);
    expect(res.affectedTicketCount).toBe(2);

    const after = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in after)) throw new Error('expected snapshot');
    expect(after.sprints).toHaveLength(0);
    expect(after.tickets.every((t) => t.sprintId === null)).toBe(true);
  });

  it('deletes tickets when deleting with delete_tickets and a matching confirmName', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in board)) throw new Error('expected snapshot');
    const sprint = board.sprints[0]!;

    const res = await h.store.deleteSprint({
      projectId: h.projectId,
      sprintId: sprint.id,
      ticketAction: 'delete_tickets',
      confirmName: sprint.name,
    });
    expect(res.deletedTicketIds).toHaveLength(2);

    const after = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in after)) throw new Error('expected snapshot');
    expect(after.tickets).toHaveLength(0);
    await expect(
      fs.access(path.join(h.vaultPath, h.slug, 'Tickets', 'VB-1.md')),
    ).rejects.toBeTruthy();
  });

  it('cleans cross-sprint blockedBy refs and writes backups when deleting tickets with the sprint', async () => {
    const h = await seed();
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('sprints' in board)) throw new Error('expected snapshot');
    const sprint = board.sprints[0]!;

    // Complete SPRINT 1 so the next import allocates a genuinely separate sprint.
    await h.store.completeSprint({ projectId: h.projectId, sprintId: sprint.id });

    // The later sprint holds a ticket that is blocked by SPRINT 1's VB-1.
    const other = await h.store.importHandoff({
      projectId: h.projectId,
      markdown: '## Ticket 9: Later ticket\n\nBlocked by: Ticket 1\n\nTasks:\n- [ ] Later task\n',
      sprintName: 'Later Sprint',
    });
    const laterKey = other.results[0]!.ticket.ticketKey;
    const laterSprintId = other.sprintId!;
    expect(laterKey).toBe('VB-3');
    expect(laterSprintId).not.toBe(sprint.id);

    const before = await listBackupFiles(h);

    const res = await h.store.deleteSprint({
      projectId: h.projectId,
      sprintId: sprint.id,
      ticketAction: 'delete_tickets',
      confirmName: sprint.name,
    });
    expect(res.deletedTicketIds).toHaveLength(2);

    // The ticket in the other sprint keeps existing but loses the dead blocker ref.
    const after = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in after)) throw new Error('expected snapshot');
    const surviving = after.tickets.find((t) => t.ticketKey === laterKey)!;
    expect(surviving.sprintId).toBe(laterSprintId);
    expect(surviving.blockedBy).toEqual([]);

    const note = await fs.readFile(
      path.join(h.vaultPath, h.slug, 'Tickets', laterKey + '.md'),
      'utf8',
    );
    expect(note).toContain('Removed blocker reference(s) to deleted key(s)');

    // Deleting notes goes through the external backup store.
    const backups = await listBackupFiles(h);
    const created = backups.filter((file) => !before.includes(file));
    expect(created.some((file) => file.includes('VB-1.md'))).toBe(true);
    expect(created.some((file) => file.includes('VB-2.md'))).toBe(true);
    expect(created.every((file) => !file.startsWith(h.vaultPath))).toBe(true);
  });
});

describe('rename_project', () => {
  it('renames the display name without renaming the folder on disk', async () => {
    const h = await seed();
    const before = await fs.readFile(projectFile(h), 'utf8');
    expect(before).toContain('name: Demo Project');

    const res = json(
      await h.store.executeMcpTool('rename_project', { projectId: h.projectId, name: 'Renamed Board' }),
    ) as { project: { name: string; slug: string } };
    expect(res.project.name).toBe('Renamed Board');
    expect(res.project.slug).toBe(h.slug);

    await expect(fs.access(path.join(h.vaultPath, h.slug, '_project.md'))).resolves.toBeUndefined();
    const after = await fs.readFile(projectFile(h), 'utf8');
    expect(after).toContain('# Renamed Board');
    expect(after).toContain('name: Renamed Board');
    expect(after).toContain('slug: ' + h.slug);
  });

  it('rejects duplicate project names case-insensitively', async () => {
    const h = await seed();
    await h.store.createProject({ name: 'Second Project' });
    const res = await h.store.executeMcpTool('rename_project', {
      projectId: h.projectId,
      name: 'second project',
    });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('CONFLICT');
  });
});

describe('deleteProject', () => {
  it('requires the exact project name and leaves the project untouched on mismatch', async () => {
    const h = await seed();
    await expect(h.store.deleteProject({ projectId: h.projectId })).rejects.toMatchObject({
      code: 'CONFIRM_NAME_MISMATCH',
    });
    await expect(
      h.store.deleteProject({ projectId: h.projectId, confirmName: 'Another Project' }),
    ).rejects.toMatchObject({ code: 'CONFIRM_NAME_MISMATCH' });
    expect((await h.store.listProjects()).map((p) => p.id)).toEqual([h.projectId]);
    await expect(fs.access(projectFile(h))).resolves.toBeUndefined();
  });

  it('deletes the entire project folder, its attachments, and leaves other projects intact', async () => {
    const h = await seed();
    await h.store.saveAttachment({
      projectId: h.projectId,
      filename: 'diagram.png',
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: 'image/png',
    });
    const other = await h.store.createProject({ name: 'Keep Me', keyPrefix: 'KM' });
    await h.store.importHandoff({
      projectId: other.id,
      markdown: '## Ticket 1: Kept ticket\n\nTasks:\n- [ ] Kept task\n',
    });
    const before = await listBackupFiles(h);

    const res = await h.store.deleteProject({ projectId: 'Demo Project', confirmName: ' demo project ' });
    expect(res).toMatchObject({
      deleted: true,
      projectId: h.projectId,
      projectName: 'Demo Project',
      slug: h.slug,
      deletedSprints: 1,
      deletedTickets: 2,
      deletedAttachments: 1,
    });

    await expect(fs.access(path.join(h.vaultPath, h.slug))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await h.store.listProjects()).map((p) => p.name)).toEqual(['Keep Me']);
    const kept = await h.store.getBoard({ projectId: other.id });
    if (!('tickets' in kept)) throw new Error('expected snapshot');
    expect(kept.tickets.map((t) => t.ticketKey)).toEqual(['KM-1']);

    const createdBackups = (await listBackupFiles(h)).filter((file) => !before.includes(file));
    expect(createdBackups.some((file) => file.includes('_project.md'))).toBe(true);
    expect(createdBackups.some((file) => file.includes('Attachments__'))).toBe(true);
    expect(createdBackups.every((file) => !file.startsWith(h.vaultPath))).toBe(true);
    await expect(
      h.store.deleteProject({ projectId: h.projectId, confirmName: 'Demo Project' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('saveAttachment', () => {
  it('stores bytes under Attachments/<uuid>.<ext> and returns an Obsidian embed', async () => {
    const h = await seed();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const res = await h.store.saveAttachment({
      projectId: h.projectId,
      filename: 'diagram.png',
      bytes,
      contentType: 'image/png',
    });

    expect(res.relativePath.startsWith('Attachments/')).toBe(true);
    expect(res.relativePath.endsWith('.png')).toBe(true);
    expect(res.obsidianEmbed).toBe('![[' + res.relativePath + ']]');
    expect(res.bytes).toBe(4);

    const onDisk = await fs.readFile(path.join(h.vaultPath, h.slug, res.relativePath));
    expect(onDisk.byteLength).toBe(4);
    expect([...onDisk]).toEqual([1, 2, 3, 4]);
  });

  it('rejects attachments larger than 10 MiB', async () => {
    const h = await seed();
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    await expect(
      h.store.saveAttachment({ projectId: h.projectId, filename: 'big.bin', bytes: big }),
    ).rejects.toMatchObject({ code: 'ATTACHMENT_TOO_LARGE' });
  });
});

describe('delete_ticket', () => {
  it('deletes an empty backlog ticket with a single call (no confirmTicketKey)', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Empty one',
        '',
        '---',
        '',
        '## Ticket 2: Has tasks',
        '',
        'Tasks:',
        '- [ ] Some task',
        '',
      ].join('\n'),
    );

    const res = json(
      await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-1' }),
    ) as {
      deleted: boolean;
      ticketId: string;
      ticketKey: string;
      deletedTaskCount: number;
      cleanedBlockerRefs: string[];
      unblockedTickets: string[];
      unblockedTasks: string[];
    };
    expect(res.deleted).toBe(true);
    expect(res.ticketKey).toBe('VB-1');
    expect(res.ticketId).toBeTruthy();
    expect(res.deletedTaskCount).toBe(0);
    expect(res.cleanedBlockerRefs).toEqual([]);

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets.map((t) => t.ticketKey)).toEqual(['VB-2']);
    await expect(
      fs.access(path.join(h.vaultPath, h.slug, 'Tickets', 'VB-1.md')),
    ).rejects.toBeTruthy();
  });

  it('requires confirmTicketKey when the ticket has tasks and throws CONFIRM_KEY_MISMATCH', async () => {
    const h = await seed();
    // VB-1 has 2 tasks -> guarded.
    const guarded = await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-1' });
    expect(guarded.isError).toBe(true);
    const payload = json(guarded) as { code: string; message?: string; error?: string };
    expect(payload.code).toBe('CONFIRM_KEY_MISMATCH');

    const wrong = await h.store.executeMcpTool('delete_ticket', {
      ticketKey: 'VB-1',
      confirmTicketKey: 'VB-2',
    });
    expect(wrong.isError).toBe(true);
    expect((json(wrong) as { code: string }).code).toBe('CONFIRM_KEY_MISMATCH');
    // Nothing was deleted.
    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets.map((t) => t.ticketKey).sort()).toEqual(['VB-1', 'VB-2']);

    const ok = json(
      await h.store.executeMcpTool('delete_ticket', {
        ticketKey: 'VB-1',
        confirmTicketKey: 'vb-1',
      }),
    ) as { deleted: boolean; deletedTaskCount: number };
    expect(ok.deleted).toBe(true);
    expect(ok.deletedTaskCount).toBe(2);
  });

  it('guards done and in_progress tickets', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: In progress empty',
        '',
        '---',
        '',
        '## Ticket 2: Done empty',
        '',
      ].join('\n'),
    );
    await h.store.updateTask({ ticketKey: 'VB-1', status: 'in_progress' });
    await h.store.updateTask({ ticketKey: 'VB-2', status: 'done' });

    const ip = await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-1' });
    expect(ip.isError).toBe(true);
    expect((json(ip) as { code: string }).code).toBe('CONFIRM_KEY_MISMATCH');

    const done = await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-2' });
    expect(done.isError).toBe(true);
    expect((json(done) as { code: string }).code).toBe('CONFIRM_KEY_MISMATCH');

    const confirmed = json(
      await h.store.executeMcpTool('delete_ticket', {
        ticketKey: 'VB-1',
        confirmTicketKey: 'VB-1',
      }),
    ) as { deleted: boolean };
    expect(confirmed.deleted).toBe(true);
  });

  it('guards a ticket that has downstream blockedBy references', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Upstream empty',
        '',
        '---',
        '',
        '## Ticket 2: Downstream empty',
        'Blocked by: Ticket 1',
        '',
      ].join('\n'),
    );

    const res = await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-1' });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('CONFIRM_KEY_MISMATCH');
  });

  it('writes an external pre-delete backup and keeps a monotonic nextTicketNumber', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Empty one',
        '',
        '---',
        '',
        '## Ticket 2: Empty two',
        '',
      ].join('\n'),
    );
    const before = await listBackupFiles(h);

    await h.store.deleteTicket({ ticketKey: 'VB-2' });

    const backups = await listBackupFiles(h);
    const created = backups.filter((file) => !before.includes(file));
    expect(created.some((file) => file.includes('VB-2.md'))).toBe(true);
    const backupBody = await fs.readFile(created.find((f) => f.includes('VB-2.md'))!, 'utf8');
    expect(backupBody).toContain('ticket_key: VB-2');
    // The backup lives OUTSIDE the vault.
    expect(created.every((file) => !file.startsWith(h.vaultPath))).toBe(true);

    // Deleting keeps the ticket number counter moving forward so keys are never reused.
    const projectNote = await fs.readFile(projectFile(h), 'utf8');
    expect(projectNote).toMatch(/next_ticket_number:\s*3/);
  });

  it('cleans downstream blockedBy refs and reports unblocked tickets/tasks', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Upstream',
        '',
        'Tasks:',
        '- [ ] Upstream task',
        '',
        '---',
        '',
        '## Ticket 2: Downstream ticket-level',
        'Blocked by: Ticket 1',
        '',
        'Tasks:',
        '- [ ] Downstream task',
        '',
        '---',
        '',
        '## Ticket 3: Downstream task-level',
        '',
        'Tasks:',
        '- [ ] Blocked task (blocked by: VB-1.T1)',
        '',
      ].join('\n'),
    );

    const res = await h.store.deleteTicket({
      ticketKey: 'VB-1',
      confirmTicketKey: 'VB-1',
    });
    expect(res.deleted).toBe(true);
    expect(res.deletedTaskCount).toBe(1);
    expect(res.cleanedBlockerRefs).toContain('VB-2');
    expect(res.cleanedBlockerRefs).toContain('VB-3.T1');
    expect(res.unblockedTickets).toContain('VB-2');
    expect(res.unblockedTasks).toContain('VB-3.T1');

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    const vb2 = board.tickets.find((t) => t.ticketKey === 'VB-2')!;
    const vb3 = board.tickets.find((t) => t.ticketKey === 'VB-3')!;
    expect(vb2.blockedBy).toEqual([]);
    expect(vb3.tasks[0]!.blockedBy).toEqual([]);

    // A concise system log is appended on every modified downstream ticket.
    const vb2Note = await fs.readFile(
      path.join(h.vaultPath, h.slug, 'Tickets', 'VB-2.md'),
      'utf8',
    );
    expect(vb2Note).toContain('Removed blocker reference(s) to deleted key(s): VB-1');
  });

  it('returns NOT_FOUND for a missing ticket', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('delete_ticket', { ticketKey: 'VB-99' });
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('NOT_FOUND');
  });

  it('validates that ticketKey is provided', async () => {
    const h = await seed();
    const res = await h.store.executeMcpTool('delete_ticket', {});
    expect(res.isError).toBe(true);
    expect((json(res) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('delete_task', () => {
  const THREE_TASK_HANDOFF = [
    '# Deck',
    '',
    '## Ticket 1: Three tasks',
    '',
    'Tasks:',
    '- [ ] Task one',
    '- [ ] Task two',
    '- [ ] Task three',
    '',
    '---',
    '',
    '## Ticket 2: Sibling blocker',
    '',
    'Tasks:',
    '- [ ] Blocked sibling (blocked by: VB-1.T3)',
    '',
  ].join('\n');

  it('removes a task, cleans sibling + cross-ticket blockers, and logs on the parent', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Parent',
        '',
        'Tasks:',
        '- [ ] Task one',
        '- [ ] Task two (blocked by: VB-1.T1)',
        '',
        '---',
        '',
        '## Ticket 2: Downstream',
        '',
        'Tasks:',
        '- [ ] Downstream task (blocked by: VB-1.T1)',
        '',
      ].join('\n'),
    );
    const boardBefore = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in boardBefore)) throw new Error('expected snapshot');

    const res = json(
      await h.store.executeMcpTool('delete_task', { taskKey: 'VB-1.T1' }),
    ) as {
      deleted: boolean;
      ticketKey: string;
      taskId: string;
      taskKey: string;
      remainingTaskCount: number;
      cleanedBlockerRefs: string[];
      unblockedTickets: string[];
      unblockedTasks: string[];
    };
    expect(res.deleted).toBe(true);
    expect(res.ticketKey).toBe('VB-1');
    expect(res.taskKey).toBe('VB-1.T1');
    expect(res.taskId).toBeTruthy();
    expect(res.remainingTaskCount).toBe(1);
    expect(res.cleanedBlockerRefs).toContain('VB-1.T2');
    expect(res.cleanedBlockerRefs).toContain('VB-2.T1');
    expect(res.unblockedTasks).toContain('VB-2.T1');

    const boardAfter = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in boardAfter)) throw new Error('expected snapshot');
    const parent = boardAfter.tickets.find((t) => t.ticketKey === 'VB-1')!;
    expect(parent.tasks.map((t) => t.taskKey)).toEqual(['VB-1.T2']);
    expect(parent.tasks[0]!.blockedBy).toEqual([]);
    expect(boardAfter.tickets.find((t) => t.ticketKey === 'VB-2')!.tasks[0]!.blockedBy).toEqual([]);
    expect(boardAfter.version).toBe(boardBefore.version + 1);

    const note = await fs.readFile(path.join(h.vaultPath, h.slug, 'Tickets', 'VB-1.md'), 'utf8');
    expect(note).toContain('Deleted task VB-1.T1: Task one');
  });

  it('deletes the last task leaving 0 tasks and preserves the ticket status', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Single task',
        '',
        'Tasks:',
        '- [ ] Only task',
        '',
      ].join('\n'),
    );
    await h.store.updateTask({ ticketKey: 'VB-1', status: 'in_progress' });

    const res = await h.store.deleteTask({ taskKey: 'VB-1.T1' });
    expect(res.remainingTaskCount).toBe(0);

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets).toHaveLength(1);
    expect(board.tickets[0]!.status).toBe('in_progress');
    expect(board.tickets[0]!.tasks).toEqual([]);
  });

  it('deletes the only incomplete task and preserves the ticket status', async () => {
    const h = await seed(
      [
        '# Deck',
        '',
        '## Ticket 1: Mixed tasks',
        '',
        'Tasks:',
        '- [x] Done task',
        '- [ ] Open task',
        '',
      ].join('\n'),
    );
    await h.store.updateTask({ ticketKey: 'VB-1', status: 'ready' });

    const res = await h.store.deleteTask({ taskKey: 'VB-1.T2' });
    expect(res.remainingTaskCount).toBe(1);

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets[0]!.status).toBe('ready');
    expect(board.tickets[0]!.tasks.map((t) => t.taskKey)).toEqual(['VB-1.T1']);
    expect(board.tickets[0]!.tasks[0]!.isDone).toBe(true);
  });

  it('keeps task numbering monotonic: deleting tail T3 then addTask creates T4', async () => {
    const h = await seed(THREE_TASK_HANDOFF);

    await h.store.deleteTask({ taskKey: 'VB-1.T3' });

    const added = await h.store.addTask({ ticketKey: 'VB-1', title: 'Task four' });
    expect(added.task.taskKey).toBe('VB-1.T4');

    const board = await h.store.getBoard({ projectId: h.projectId });
    if (!('tickets' in board)) throw new Error('expected snapshot');
    expect(board.tickets.find((t) => t.ticketKey === 'VB-1')!.tasks.map((t) => t.taskKey)).toEqual([
      'VB-1.T1',
      'VB-1.T2',
      'VB-1.T4',
    ]);
    // The deleted T3 key must never be reused.
    expect(board.tickets.find((t) => t.ticketKey === 'VB-1')!.tasks.some((t) => t.taskKey === 'VB-1.T3')).toBe(false);
  });

  it('rejects a mismatched ticketKey guard and unknown task keys', async () => {
    const h = await seed(THREE_TASK_HANDOFF);

    const mismatch = await h.store.executeMcpTool('delete_task', {
      taskKey: 'VB-1.T1',
      ticketKey: 'VB-2',
    });
    expect(mismatch.isError).toBe(true);
    expect((json(mismatch) as { code: string }).code).toBe('NOT_FOUND');

    const ok = json(
      await h.store.executeMcpTool('delete_task', { taskKey: 'VB-1.T1', ticketKey: 'VB-1' }),
    ) as { deleted: boolean };
    expect(ok.deleted).toBe(true);

    const missing = await h.store.executeMcpTool('delete_task', { taskKey: 'VB-1.T9' });
    expect(missing.isError).toBe(true);
    expect((json(missing) as { code: string }).code).toBe('NOT_FOUND');

    const invalid = await h.store.executeMcpTool('delete_task', {});
    expect(invalid.isError).toBe(true);
    expect((json(invalid) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('no temp files anywhere in the vault', () => {
  it('never creates .tmp or .bak files inside the vault after full workflow', async () => {
    const h = await seed();
    await h.store.updateTask({ ticketKey: 'VB-1', claim: true }, 'agent:antigravity');
    await h.store.addTask({ ticketKey: 'VB-1', title: 'Another task' });
    await h.store.saveAttachment({
      projectId: h.projectId,
      filename: 'notes.txt',
      bytes: new Uint8Array([65, 66]),
      contentType: 'text/plain',
    });

    const found: string[] = [];
    async function walk(dir: string): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(tmp|bak)$/i.test(entry.name)) found.push(full);
      }
    }
    await walk(h.vaultPath);
    expect(found).toEqual([]);
  });
});
