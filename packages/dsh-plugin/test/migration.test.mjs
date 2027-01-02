import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TicketboardEngine } from '../engine.js';
import { migrateLegacyBoard, previewMigration } from '../migration.js';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vibeboard-migration-'));
try {
  const legacyPath = path.join(tmp, 'legacy-board.json');
  const now = '2026-12-14T02:20:52.926Z';
  const legacy = {
    version: 1,
    projects: [{ id: 'p1', key: 'OLD', name: 'Old Board', repoPath: 'C:/demo/repo', createdAt: now }],
    sprints: [{ id: 's1', projectId: 'p1', name: 'Old Sprint', goal: 'Ship old work', status: 'completed', orderIndex: 0, createdAt: now, completedAt: now }],
    tickets: [{ id: 't1', projectId: 'p1', sprintId: 's1', ticketKey: 'OLD-1', title: 'Legacy ticket', type: 'Feature', priority: 'Critical', status: 'done', position: 0, claimedBy: 'you', blockedBy: [], externalBlockers: ['awaiting review'], files: 'a.js, b.js', context: '~50k = 25k fixed + 20k files + 5k verify', precheck: 'a.js exists', contracts: 'api shape', verify: 'npm test', guard: 'no network', tasks: [{ id: 'task-a', taskKey: 'T1', title: 'Do the work', isDone: true, orderIndex: 0, blockedBy: [], verify: 'npm test -- legacy task', handoffDelta: 'Changed: a.js\nContracts: api shape\nVerified: npm test PASS\nNext/Caveats: None' }], createdAt: now, updatedAt: now }],
    pulls: [{ id: 'pull1', projectId: 'p1', scope: 'sprint', ticketKey: null, sprintId: 's1', currentTask: 'OLD-1.T1', status: 'active', createdAt: now, updatedAt: now, sessionId: 'old-session', workspace: null, model: null }],
    logs: [{ id: 'l1', at: now, kind: 'import', ticketKey: 'OLD-1', text: 'Imported 1 ticket' }, { id: 'l2', at: now, kind: 'sprint', ticketKey: '', text: 'Completed Old Sprint' }],
  };
  await fs.writeFile(legacyPath, JSON.stringify(legacy, null, 2), 'utf8');
  const vaultPath = path.join(tmp, 'vault');
  const runtimeDir = path.join(tmp, 'state');
  const engine = new TicketboardEngine({ vaultPath, runtimeDir, legacyBoardPath: legacyPath });
  const preview = await previewMigration(engine);
  assert.equal(preview.available, true);
  assert.deepEqual(preview.counts, { projects: 1, sprints: 1, tickets: 1, tasks: 1, logs: 2, ticketLogs: 1, unattachedLogs: 1, pulls: 1 });
  const result = await migrateLegacyBoard(engine);
  assert.equal(result.migrated, true);
  assert.equal(result.counts.tickets, 1);
  const board = await engine.readBoardView({ includeCompleted: true });
  assert.equal(board.projects[0].key, 'OLD');
  assert.equal(board.tickets.length, 1);
  assert.equal(board.tickets[0].status, 'done');
  assert.equal(board.tickets[0].context, '~50k = 25k fixed + 20k files + 5k verify');
  assert.equal(board.tickets[0].externalBlockers[0], 'awaiting review');
  assert.match(board.tickets[0].tasks[0].handoffDelta, /Verified: npm test PASS/);
  assert.equal(board.tickets[0].tasks[0].verify, 'npm test -- legacy task');
  const note = await fs.readFile(path.join(vaultPath, 'old-board', 'Tickets', 'OLD-1.md'), 'utf8');
  assert.match(note, /## Context/);
  assert.match(note, /OLD-1\.T1/);
  assert.match(note, /Imported 1 ticket/);
  const activity = await fs.readFile(path.join(vaultPath, 'old-board', 'Legacy Activity Log.md'), 'utf8');
  assert.match(activity, /Completed Old Sprint/);
  const runtime = await engine.getRuntime();
  assert.equal(runtime.history.length, 1);
  assert.equal(runtime.history[0].status, 'cancelled');
  assert.equal(runtime.history[0].migrated, true);
  assert.equal(runtime.activeRun, null);
  const backed = JSON.parse(await fs.readFile(result.backupPath, 'utf8'));
  assert.equal(backed.tickets[0].ticketKey, 'OLD-1');
  const again = await previewMigration(engine);
  assert.equal(again.available, false);
  assert.match(again.reason, /already contains a VibeBoard project/);
  await assert.rejects(migrateLegacyBoard(engine), (error) => error.code === 'MIGRATION_UNAVAILABLE');

  const occupiedVault = path.join(tmp, 'occupied-vault');
  await fs.mkdir(occupiedVault, { recursive: true });
  await fs.writeFile(path.join(occupiedVault, 'Personal Note.md'), '# Do not touch', 'utf8');
  const occupied = new TicketboardEngine({ vaultPath: occupiedVault, runtimeDir: path.join(tmp, 'state2'), legacyBoardPath: legacyPath });
  const occupiedPreview = await previewMigration(occupied);
  assert.equal(occupiedPreview.available, false);
  assert.equal(occupiedPreview.vaultEmpty, false);
  assert.match(occupiedPreview.reason, /Personal Note\.md/);
  console.log('MIGRATION OK');
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
