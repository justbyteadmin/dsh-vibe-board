import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TicketboardEngine, defaultVaultPath, validateHandoffDelta, checkHandoffDeltaSubstance } from '../engine.js';
import { computeFactoryMetrics } from '../metrics.js';
import { TicketLogKindSchema } from '@vibeboard/shared';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vibeboard-engine-'));
const vaultPath = path.join(tmp, 'vault');
const engine = new TicketboardEngine({ vaultPath, runtimeDir: path.join(tmp, 'state'), legacyBoardPath: path.join(tmp, 'missing-board.json') });
const delta = 'Changed: a.ts\nContracts: exported API\nVerified: npm test PASS (commit abc1234def5678)\nNext/Caveats: None';
const deltaWithoutSha = 'Changed: a.ts\nContracts: exported API\nVerified: npm test PASS\nNext/Caveats: None';
const expectCode = async (promise, code) => {
  await assert.rejects(promise, (error) => { assert.equal(error.code, code, String(error.message)); return true; });
};

try {
  const markdown = [
    'Ticket 1: First ticket',
    'Type: Feature',
    'Priority: High',
    'Blocked By: None',
    'Files: a.ts, b.ts',
    'Context: ~54k = 25k fixed + 22k files + 7k verify',
    'Precheck: repo exists',
    'Contracts: do a thing',
    'Tasks:',
    '- [ ] Do first task',
    '- [ ] Do second task',
    'Verify: npm test',
    'Guard: stays local',
    '',
    'Ticket 2: Dependent ticket',
    'Type: Feature',
    'Priority: Medium',
    'Blocked By: Ticket 1',
    'Files: c.ts',
    'Context: ~40k budget',
    'Tasks:',
    '- [ ] Dependent task',
    'Verify: npm test',
    'Guard: waits for ticket one',
    '',
  ].join('\n');
  const imported = await engine.importHandoff({ markdown, project: 'TEST', projectName: 'Test Board', sprintName: 'Sprint 1', sprintGoal: 'Ship it', repoPath: 'C:/demo/ticketboard' });
  assert.equal(imported.count, 2);
  assert.equal(imported.projectKey, 'TEST');
  assert.deepEqual(imported.tickets.map((row) => row.ticketKey), ['TEST-1', 'TEST-2']);
  const board = await engine.readBoardView({ includeCompleted: true });
  assert.equal(board.projects[0].repoPath, 'C:/demo/ticketboard');
  assert.equal(board.sprints.length, 1);
  assert.equal(board.tickets.length, 2);
  assert.equal(board.tickets[0].context, '~54k = 25k fixed + 22k files + 7k verify');
  assert.equal(board.tickets[1].isBlocked, true);
  assert.equal(board.tickets[0].tasks[0].taskKey, 'T1');
  const summary = await engine.summary({ projectKey: 'TEST', includeCompleted: true });
  assert.equal(summary.tickets.length, 2);
  assert.equal(summary.file, vaultPath);

  const spec = await engine.getSpec({ ticketKey: 'TEST-1', taskKey: 'T1' });
  assert.match(spec.text, /VibeBoard Ref: TEST-1 \/ TEST-1\.T1/);
  assert.match(spec.text, /- Context: ~54k = 25k fixed \+ 22k files \+ 7k verify/);
  assert.equal(validateHandoffDelta(delta), true);
  assert.equal(validateHandoffDelta('Changed: a\nContracts: b\nVerified: c'), false);
  assert.equal(validateHandoffDelta('Changed: a\nContracts: b\nDeviations: none\nVerified: c'), true);

  await expectCode(engine.updateTicket({ ticketKey: 'TEST-2', claim: true }, { actor: 'agent', enforceDelta: true }), 'UPSTREAM_BLOCKED');
  const claimed = await engine.updateTicket({ ticketKey: 'TEST-1', claim: true }, { actor: 'agent', enforceDelta: true });
  assert.equal(claimed.status, 'in_progress');
  assert.equal(claimed.claimedBy, 'agent');
  await expectCode(engine.updateTicket({ ticketKey: 'TEST-1', taskKey: 'T1', isDone: true }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  await expectCode(engine.updateTicket({ ticketKey: 'TEST-1', taskKey: 'T1', isDone: true, handoffDelta: 'Changed: only one line' }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  const closed = await engine.updateTicket({ ticketKey: 'TEST-1', taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true });
  assert.equal(closed.tasks.find((row) => row.taskKey === 'T1').isDone, true);
  assert.equal(closed.status, 'in_progress');
  const added = await engine.updateTicket({ ticketKey: 'TEST-1', addTask: 'Follow up' }, { actor: 'agent', enforceDelta: true });
  assert.equal(added.addedTask.taskKey, 'T3');
  await engine.updateTicket({ ticketKey: 'TEST-1', taskKey: 'T2', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true });
  const finished = await engine.updateTicket({ ticketKey: 'TEST-1', taskKey: 'T3', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true });
  assert.equal(finished.status, 'done');
  const stillDone = await engine.updateTicket({ ticketKey: 'TEST-1', status: 'done' }, { actor: 'agent', enforceDelta: true });
  assert.equal(stillDone.status, 'done');

  const ticket2 = await engine.updateTicket({ ticketKey: 'TEST-2', claim: true }, { actor: 'agent', enforceDelta: true });
  assert.equal(ticket2.status, 'in_progress');
  const ticket2Path = path.join(vaultPath, 'test-board', 'Tickets', 'TEST-2.md');
  const originalNote = await fs.readFile(ticket2Path, 'utf8');
  assert.match(originalNote, /- \[ \] \*\*TEST-2\.T1\*\*/);
  await fs.writeFile(ticket2Path, originalNote.replace('- [ ] **TEST-2.T1**', '- [x] **TEST-2.T1**'), 'utf8');
  const external = await engine.checkExternalChanges();
  assert.equal(external.changed, true);
  assert.equal(external.externalCompleted.length, 1);
  assert.equal(external.externalCompleted[0].ticketKey, 'TEST-2');
  const afterExternal = await engine.readBoardView({ includeCompleted: true });
  assert.equal(afterExternal.tickets.find((t) => t.ticketKey === 'TEST-2').status, 'done');
  const noteAfter = await fs.readFile(ticket2Path, 'utf8');
  assert.match(noteAfter, /\(human\): Completed TEST-2\.T1 in Obsidian/);

  const more = await engine.importHandoff({ markdown: ['Ticket 1: Third ticket','Type: Feature','Priority: Low','Tasks:','- [ ] Third task',''].join('\n'), project: 'TEST', sprintName: 'Sprint 1' });
  assert.equal(more.tickets[0].ticketKey, 'TEST-3');
  const reusedSprint = await engine.readBoardView({ includeCompleted: true });
  assert.equal(reusedSprint.sprints.length, 1);
  assert.equal(reusedSprint.sprints[0].taskCount, 5);
  assert.equal(reusedSprint.sprints[0].doneTaskCount, 4);
  await assert.rejects(engine.editSprint({ action: 'complete', sprint: reusedSprint.sprints[0].id }, { actor: 'agent' }), (error) => {
    assert.equal(error.code, 'SPRINT_INCOMPLETE');
    assert.match(error.message, /TEST-3\.T1/);
    return true;
  });
  await engine.updateTicket({ ticketKey: 'TEST-3', taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true });
  const completed = await engine.editSprint({ action: 'complete', sprint: reusedSprint.sprints[0].id }, { actor: 'agent' });
  assert.equal(completed.sprint.status, 'completed');
  const progressBoard = await engine.readBoardView({ projectKey: 'TEST', includeCompleted: true });
  const progressSprint = progressBoard.sprints.find((row) => row.id === reusedSprint.sprints[0].id);
  assert.equal(progressSprint.taskCount, 5);
  assert.equal(progressSprint.doneTaskCount, 5);
  const archivedSprint = await engine.store.createSprint({ projectId: completed.sprint.projectId, name: 'Archived Sprint', status: 'archived' });
  await expectCode(engine.editSprint({ action: 'complete', sprint: archivedSprint.sprint.id, project: 'TEST' }, { actor: 'agent' }), 'SPRINT_ALREADY_COMPLETED');
  const archivedView = (await engine.readBoardView({ projectKey: 'TEST', includeCompleted: true })).sprints.find((row) => row.id === archivedSprint.sprint.id);
  assert.equal(archivedView.status, 'archived');
  const projectCreated = await engine.createOrRenameProject({ name: 'Another Board', key: 'ANOTHER', repoPath: 'C:/demo/another-board' });
  assert.equal(projectCreated.project.key, 'ANOTHER');
  const renamed = await engine.createOrRenameProject({ project: 'ANOTHER', name: 'Renamed Board' });
  assert.equal(renamed.project.name, 'Renamed Board');
  const createdSprint = await engine.editSprint({ action: 'create', project: 'ANOTHER', name: 'Planned', goal: 'Later' }, { actor: 'agent' });
  assert.equal(createdSprint.sprint.status, 'planned');

  // --- project deletion requires the exact name, removes the vault folder, and
  // cancels an active Pull that belongs to the deleted project ---
  const deleteSeed = await engine.importHandoff({
    markdown: ['Ticket 1: Deleting ticket', 'Type: Feature', 'Priority: Medium', 'Tasks:', '- [ ] Delete task', ''].join('\n'),
    project: 'ANOTHER', sprintName: 'Planned',
  });
  assert.equal(deleteSeed.count, 1);
  await expectCode(engine.deleteProject({ project: 'ANOTHER' }), 'CONFIRM_NAME_MISMATCH');
  await expectCode(engine.deleteProject({ project: 'ANOTHER', confirmName: 'Wrong Name' }), 'CONFIRM_NAME_MISMATCH');
  assert.ok((await engine.readBoardView({ includeCompleted: true })).projects.some((p) => p.key === 'ANOTHER'));
  // Another DSH window writes runtime.json through its own engine instance.
  // The deleting window must read that fresh state instead of a cached null.
  const peerEngine = new TicketboardEngine({ vaultPath, runtimeDir: path.join(tmp, 'state'), legacyBoardPath: path.join(tmp, 'missing-board.json') });
  await peerEngine.getRuntime();
  await peerEngine.setActiveRun({
    id: 'run-delete-project', projectId: projectCreated.project.id, scope: 'sprint',
    sprintId: createdSprint.sprint.id, status: 'active', currentTask: null, sessionId: null,
  });
  assert.equal((await engine.getRuntime()).activeRun.id, 'run-delete-project');
  await peerEngine.updateActiveRun({ status: 'paused' });
  assert.equal((await engine.getRuntime()).activeRun.status, 'paused');
  const deletedProject = await engine.deleteProject({ project: 'ANOTHER', confirmName: 'renamed board' });
  assert.equal(deletedProject.deleted, true);
  assert.equal(deletedProject.projectId, projectCreated.project.id);
  assert.equal(deletedProject.deletedSprints, 1);
  assert.equal(deletedProject.deletedTickets, 1);
  assert.equal(deletedProject.cancelledPullId, 'run-delete-project');
  const afterProjectDelete = await engine.readBoardView({ includeCompleted: true });
  assert.ok(!afterProjectDelete.projects.some((p) => p.key === 'ANOTHER'));
  const runtimeAfterDelete = await engine.getRuntime();
  assert.equal(runtimeAfterDelete.activeRun, null);
  assert.equal(runtimeAfterDelete.history.at(-1).id, 'run-delete-project');
  assert.equal(runtimeAfterDelete.history.at(-1).status, 'cancelled');
  await assert.rejects(fs.access(path.join(vaultPath, deletedProject.project.slug)), { code: 'ENOENT' });
  await expectCode(engine.deleteProject({ project: 'ANOTHER', confirmName: 'Renamed Board' }), 'NOT_FOUND');

  // --- R1-a substance gate (S3 audit R1: format-only delta accepted placeholders) ---
  assert.equal(checkHandoffDeltaSubstance(delta).ok, true);
  assert.equal(checkHandoffDeltaSubstance('Changed: a.ts\nContracts: unchanged\nVerified: npm test PASS\nNext/Caveats: None').ok, true);
  assert.equal(checkHandoffDeltaSubstance('Changed: none\nContracts: none\nVerified: npm test 13/13 PASS (commit abc1234def)\nNext/Caveats: none').ok, true);
  assert.equal(checkHandoffDeltaSubstance('Changed: looks good\nContracts: exported API\nVerified: npm test PASS\nNext/Caveats: None').ok, false);
  assert.equal(checkHandoffDeltaSubstance('Changed: a.ts\nContracts: same\nVerified: npm test PASS\nNext/Caveats: None').ok, false);
  assert.equal(checkHandoffDeltaSubstance('Changed: a.ts\nContracts: exported API\nVerified: looks good\nNext/Caveats: None').ok, false);
  assert.equal(checkHandoffDeltaSubstance('Changed: a.ts\nContracts: exported API\nVerified: n/a\nNext/Caveats: None').ok, false);
  assert.equal(checkHandoffDeltaSubstance('Changed: a.ts\nContracts: exported API\nVerified: done\nNext/Caveats: None').ok, false);
  const substanceImport = await engine.importHandoff({ markdown: ['Ticket 1: Substance gate', 'Type: Feature', 'Priority: Medium', 'Tasks:', '- [ ] Substance task', ''].join('\n'), project: 'TEST', sprintName: 'Sprint 1' });
  const substanceKey = substanceImport.tickets[0].ticketKey;
  await expectCode(engine.updateTicket({ ticketKey: substanceKey, taskKey: 'T1', isDone: true, handoffDelta: 'Changed: looks good\nContracts: fine\nVerified: done\nNext/Caveats: none' }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  const substanceClosed = await engine.updateTicket({ ticketKey: substanceKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true });
  assert.equal(substanceClosed.updated, true);

  // --- R1-d forceOverride requires a recorded reason ---
  await expectCode(engine.updateTicket({ ticketKey: substanceKey, taskKey: 'T1', isDone: false, forceOverride: true }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  await expectCode(engine.updateTicket({ ticketKey: substanceKey, taskKey: 'T1', isDone: false, forceOverride: true, forceOverrideReason: 'short' }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  const reopened = await engine.updateTicket({ ticketKey: substanceKey, taskKey: 'T1', isDone: false, handoffDelta: delta, forceOverride: true, forceOverrideReason: 'user confirmed in this session that reopening the task is intended' }, { actor: 'agent', enforceDelta: true });
  assert.equal(reopened.updated, true);

  // --- R1-e git SHA reconciliation when repoPath is a git repository ---
  const gitDir = path.join(tmp, 'git-repo');
  await fs.mkdir(path.join(gitDir, '.git'), { recursive: true });
  const shaImport = await engine.importHandoff({ markdown: ['Ticket 1: Sha gate', 'Type: Feature', 'Priority: Medium', 'Tasks:', '- [ ] Sha task', ''].join('\n'), project: 'SHA', projectName: 'SHA Board', sprintName: 'Sprint 1', repoPath: gitDir });
  const shaKey = shaImport.tickets[0].ticketKey;
  await expectCode(engine.updateTicket({ ticketKey: shaKey, taskKey: 'T1', isDone: true, handoffDelta: deltaWithoutSha }, { actor: 'agent', enforceDelta: true }), 'VALIDATION_ERROR');
  const shaClosed = await engine.updateTicket({ ticketKey: shaKey, taskKey: 'T1', isDone: true, handoffDelta: 'Changed: a.ts\nContracts: exported API\nVerified: npm test PASS (commit abc1234def5678)\nNext/Caveats: None' }, { actor: 'agent', enforceDelta: true });
  assert.equal(shaClosed.updated, true);

  // --- DoR gate (TICKETBO-2.T3): a transition into ready is rejected with
  // VALIDATION_ERROR naming the missing fields unless the ticket carries a
  // non-empty verify and at least one contract; spike and docs tickets are
  // exempt; a ready import of non-DoR tickets demotes them to backlog and
  // appends a 'DoR gate: missing <fields>' system log; non-ready transitions
  // (including moving out of ready) are never gated ---
  const dorImport = await engine.importHandoff({
    markdown: [
      'Ticket 1: No verify no contracts',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Bare task',
      '',
      'Ticket 2: Verify only',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Verify task',
      'Verify: npm test',
      '',
      'Ticket 3: Contracts only',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Contracts task',
      'Contracts: exports a stable API',
      '',
      'Ticket 4: Spike exempt',
      'Type: Spike',
      'Priority: Low',
      'Tasks:',
      '- [ ] Spike task',
      '',
      'Ticket 5: Docs exempt',
      'Type: Docs',
      'Priority: Low',
      'Tasks:',
      '- [ ] Docs task',
      '',
      'Ticket 6: Ready compliant',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Ready task',
      'Verify: npm test',
      'Contracts: exports a stable API',
      '',
    ].join('\n'),
    project: 'DOR',
    projectName: 'DoR Board',
    sprintName: 'DoR Sprint',
    targetStatus: 'backlog',
  });
  assert.equal(dorImport.count, 6);
  assert.deepEqual(dorImport.tickets.map((row) => row.ticketKey), ['DOR-1', 'DOR-2', 'DOR-3', 'DOR-4', 'DOR-5', 'DOR-6']);
  const dorBoard = async () => engine.readBoardView({ projectKey: 'DOR', includeCompleted: true });
  const dorStatus = async (ticketKey) => (await dorBoard()).tickets.find((ticket) => ticket.ticketKey === ticketKey).status;

  // ready blocked without verify / without contracts: the VALIDATION_ERROR
  // names the missing fields and the rejected transition writes nothing
  await assert.rejects(engine.updateTicket({ ticketKey: 'DOR-3', status: 'ready' }, { actor: 'agent', enforceDelta: true }), (error) => {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /missing verify\b/);
    return true;
  });
  assert.equal(await dorStatus('DOR-3'), 'backlog');
  await assert.rejects(engine.updateTicket({ ticketKey: 'DOR-2', status: 'ready' }, { actor: 'agent', enforceDelta: true }), (error) => {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /missing contracts\b/);
    return true;
  });
  await assert.rejects(engine.updateTicket({ ticketKey: 'DOR-1', status: 'ready' }, { actor: 'agent', enforceDelta: true }), (error) => {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /missing verify and contracts/);
    return true;
  });
  assert.equal(await dorStatus('DOR-1'), 'backlog');
  assert.equal(await dorStatus('DOR-2'), 'backlog');

  // spike and docs tickets are exempt from the DoR requirements, and a
  // DoR-compliant ticket moves into ready without obstruction
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-4', status: 'ready' }, { actor: 'agent', enforceDelta: true })).status, 'ready');
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-5', status: 'ready' }, { actor: 'agent', enforceDelta: true })).status, 'ready');
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-6', status: 'ready' }, { actor: 'agent', enforceDelta: true })).status, 'ready');

  // a ready import of non-DoR tickets demotes them to backlog; compliant and
  // exempt (spike/docs) imports land in ready unchanged
  const demotedImport = await engine.importHandoff({
    markdown: [
      'Ticket 1: Demoted bare ticket',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Demoted task',
      '',
      'Ticket 2: Ready import passes',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Passing task',
      'Verify: npm test',
      'Contracts: exports a stable API',
      '',
      'Ticket 3: Spike import exempt',
      'Type: Spike',
      'Priority: Low',
      'Tasks:',
      '- [ ] Spike import task',
      '',
      'Ticket 4: Docs import exempt',
      'Type: Docs',
      'Priority: Low',
      'Tasks:',
      '- [ ] Docs import task',
      '',
      'Ticket 5: Verify-only demoted ticket',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Verify-only task',
      'Verify: npm test',
      '',
    ].join('\n'),
    project: 'DOR',
    sprintName: 'DoR Sprint',
    targetStatus: 'ready',
  });
  assert.deepEqual(demotedImport.tickets.map((row) => row.ticketKey), ['DOR-7', 'DOR-8', 'DOR-9', 'DOR-10', 'DOR-11']);
  assert.equal(await dorStatus('DOR-7'), 'backlog');
  assert.equal(await dorStatus('DOR-8'), 'ready');
  assert.equal(await dorStatus('DOR-9'), 'ready');
  assert.equal(await dorStatus('DOR-10'), 'ready');
  assert.equal(await dorStatus('DOR-11'), 'backlog');

  // Tickets already ready or beyond are never demoted: re-importing the
  // non-DoR spike with targetStatus ready keeps it in ready
  const spikeReimport = await engine.importHandoff({
    markdown: ['Ticket 1: Spike import exempt', 'Type: Spike', 'Priority: Low', 'Tasks:', '- [ ] Spike import task', ''].join('\n'),
    project: 'DOR',
    sprintName: 'DoR Sprint',
    targetStatus: 'ready',
  });
  assert.equal(spikeReimport.tickets[0].ticketKey, 'DOR-9');
  assert.equal(await dorStatus('DOR-9'), 'ready');

  // the demoted imports carry exactly one system log each naming the missing
  // fields; the backlog-target imports (DOR-1..6) carry no DoR log at all
  const dorProjectId = (await dorBoard()).projectId;
  const dorGateLogs = (await engine.store.getBoard({ projectId: dorProjectId, includeLogs: true })).logs.filter((log) => log.message.startsWith('DoR gate: missing '));
  assert.ok(dorGateLogs.length > 0 && dorGateLogs.every((log) => log.kind === 'system'));
  assert.deepEqual(dorGateLogs.map((log) => log.message).sort(), ['DoR gate: missing contracts', 'DoR gate: missing verify and contracts']);

  // an in_progress non-DoR ticket is unaffected: claim, non-ready status
  // moves, and task closure all work; the gate still fires on any transition
  // back into ready, and moving out of ready is never gated
  const dor1Claimed = await engine.updateTicket({ ticketKey: 'DOR-1', claim: true }, { actor: 'agent', enforceDelta: true });
  assert.equal(dor1Claimed.status, 'in_progress');
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-1', status: 'in_review' }, { actor: 'agent', enforceDelta: true })).status, 'in_review');
  await assert.rejects(engine.updateTicket({ ticketKey: 'DOR-1', status: 'ready' }, { actor: 'agent', enforceDelta: true }), (error) => {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.match(error.message, /missing verify and contracts/);
    return true;
  });
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-1', taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: 'agent', enforceDelta: true })).status, 'done');
  assert.equal((await engine.updateTicket({ ticketKey: 'DOR-4', status: 'in_progress' }, { actor: 'agent', enforceDelta: true })).status, 'in_progress');

  // --- factory metrics fixtures (TICKETBO-1.T4): computeFactoryMetrics is pure,
  // deterministic, and read-only over board snapshots + pull runtime ---
  const isoMs = (ms) => new Date(ms).toISOString();
  const t0 = Date.parse('2026-01-01T00:00:00.000Z');
  const fixtureProject = { id: 'proj_fixture', keyPrefix: 'MT', name: 'Fixture Board', slug: 'fixture-board' };
  const fixtureBoard = (project, tickets, logs) => ({ project, sprints: [], tickets, logs, version: 1, conflicts: [] });
  const doneTask = (ticketId, taskKey, completedAt) => ({ id: 'task_' + taskKey, ticketId, taskKey, title: 'fixture task', isDone: true, completedAt });
  const fixtureLog = (ticketId, ticketKey, actor, kind, message, createdAt, taskKey) => ({
    id: 'log_' + ticketKey + '_' + createdAt,
    ticketId,
    ticketKey,
    ...(taskKey === undefined ? {} : { taskKey }),
    actor,
    kind,
    message,
    createdAt,
  });
  const zeroGroup = {
    tickets: { total: 0, done: 0 },
    leadTime: { averageMs: 0, medianMs: 0, sampleCount: 0 },
    firstPassYield: { rate: 0, firstPassCount: 0, doneCount: 0 },
    rework: { rate: 0, reopenCount: 0, doneToggleCount: 0 },
    humanIntervention: { rate: 0, interventionCount: 0, logCount: 0 },
  };

  {
    // (a) known lead times: task completedAt deltas plus the updatedAt fallback,
    // and a not-done ticket excluded from the lead-time sample
    const tickets = [
      { id: 'tick_a', ticketKey: 'MT-1', title: 'Known lead', type: 'feature', status: 'done', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 60000), tasks: [doneTask('tick_a', 'MT-1.T1', isoMs(t0 + 60000))] },
      { id: 'tick_b', ticketKey: 'MT-2', title: 'Longer lead', type: 'bug', status: 'done', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 180000), tasks: [doneTask('tick_b', 'MT-2.T1', isoMs(t0 + 180000))] },
      { id: 'tick_c', ticketKey: 'MT-3', title: 'updatedAt fallback', type: 'chore', status: 'done', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 300000), tasks: [] },
      { id: 'tick_d', ticketKey: 'MT-4', title: 'Not done yet', type: 'feature', status: 'in_progress', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 600000), tasks: [doneTask('tick_d', 'MT-4.T1', isoMs(t0 + 600000))] },
    ];
    const boards = [fixtureBoard(fixtureProject, tickets, [])];
    const frozen = structuredClone(boards);
    const metrics = computeFactoryMetrics(boards, { version: 1, activeRun: null, history: [] });
    assert.equal(metrics.overall.tickets.total, 4);
    assert.equal(metrics.overall.tickets.done, 3);
    assert.equal(metrics.overall.leadTime.sampleCount, 3);
    assert.equal(metrics.overall.leadTime.averageMs, 180000);
    assert.equal(metrics.overall.leadTime.medianMs, 180000);
    assert.deepEqual(metrics.byType.feature.tickets, { total: 2, done: 1 });
    assert.deepEqual(metrics.byType.bug.tickets, { total: 1, done: 1 });
    assert.deepEqual(metrics.byType.chore.tickets, { total: 1, done: 1 });
    assert.deepEqual(boards, frozen);
  }

  {
    // (b) first-pass yield with a reopen: the reopened done ticket is excluded
    // from first pass while the clean done ticket counts; rework counts the
    // Completed/Reopened task_toggle logs and the human log is an intervention
    const tickets = [
      { id: 'tick_p1', ticketKey: 'MT-1', title: 'Clean done', type: 'feature', status: 'done', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 60000), tasks: [doneTask('tick_p1', 'MT-1.T1', isoMs(t0 + 60000))] },
      { id: 'tick_p2', ticketKey: 'MT-2', title: 'Reopened then done', type: 'bug', status: 'done', createdAt: isoMs(t0), updatedAt: isoMs(t0 + 120000), tasks: [doneTask('tick_p2', 'MT-2.T1', isoMs(t0 + 120000))] },
    ];
    const logs = [
      fixtureLog('tick_p1', 'MT-1', 'agent', 'task_toggle', 'Completed MT-1.T1', isoMs(t0 + 60000), 'MT-1.T1'),
      fixtureLog('tick_p2', 'MT-2', 'agent', 'task_toggle', 'Completed MT-2.T1', isoMs(t0 + 60000), 'MT-2.T1'),
      fixtureLog('tick_p2', 'MT-2', 'agent', 'task_toggle', 'Reopened MT-2.T1', isoMs(t0 + 90000), 'MT-2.T1'),
      fixtureLog('tick_p2', 'MT-2', 'human', 'comment', 'Checked the fix by hand', isoMs(t0 + 100000)),
    ];
    const boards = [fixtureBoard(fixtureProject, tickets, logs)];
    const frozen = structuredClone(boards);
    const metrics = computeFactoryMetrics(boards, {
      version: 1,
      activeRun: { id: 'run-metrics', status: 'paused' },
      history: [{ id: 'run-metrics-0', status: 'error', error: { message: 'boom' } }, { id: 'run-metrics-2', status: 'completed' }],
    });
    assert.equal(metrics.overall.leadTime.averageMs, 90000);
    assert.deepEqual(metrics.overall.firstPassYield, { rate: 0.5, firstPassCount: 1, doneCount: 2 });
    assert.deepEqual(metrics.overall.rework, { rate: 0.5, reopenCount: 1, doneToggleCount: 2 });
    assert.deepEqual(metrics.overall.humanIntervention, { rate: 0.25, interventionCount: 1, logCount: 4 });
    assert.deepEqual(metrics.byType.feature.firstPassYield, { rate: 1, firstPassCount: 1, doneCount: 1 });
    assert.deepEqual(metrics.byType.bug.firstPassYield, { rate: 0, firstPassCount: 0, doneCount: 1 });
    assert.deepEqual(metrics.byType.chore.tickets, { total: 0, done: 0 });
    assert.equal(metrics.byProject.length, 1);
    assert.equal(metrics.byProject[0].projectId, 'proj_fixture');
    assert.equal(metrics.byProject[0].keyPrefix, 'MT');
    assert.deepEqual(metrics.byProject[0].firstPassYield, { rate: 0.5, firstPassCount: 1, doneCount: 2 });
    assert.deepEqual(metrics.pulls, { total: 3, pauseCount: 1, errorCount: 1 });
    assert.deepEqual(boards, frozen);
  }

  {
    // (c) empty board / no boards: every metric stays a finite zero, never NaN
    const metricsNoBoards = computeFactoryMetrics([], {});
    assert.deepEqual(metricsNoBoards.overall, zeroGroup);
    assert.deepEqual(metricsNoBoards.byProject, []);
    assert.deepEqual(metricsNoBoards.pulls, { total: 0, pauseCount: 0, errorCount: 0 });
    for (const type of ['feature', 'bug', 'chore', 'spike', 'refactor', 'docs']) {
      assert.deepEqual(metricsNoBoards.byType[type], zeroGroup);
    }
    assert.equal('other' in metricsNoBoards.byType, false);

    const emptyBoard = fixtureBoard(fixtureProject, [], []);
    const frozen = structuredClone(emptyBoard);
    const metricsEmptyBoard = computeFactoryMetrics([emptyBoard], { version: 1, activeRun: null, history: [] });
    assert.deepEqual(metricsEmptyBoard.overall, zeroGroup);
    assert.equal(metricsEmptyBoard.byProject.length, 1);
    assert.deepEqual(metricsEmptyBoard.byProject[0], { projectId: 'proj_fixture', keyPrefix: 'MT', name: 'Fixture Board', slug: 'fixture-board', ...zeroGroup });
    assert.deepEqual(emptyBoard, frozen);
    const assertFinite = (value) => {
      if (typeof value === 'number') assert.ok(Number.isFinite(value), 'metric must not be NaN: ' + value);
      else if (Array.isArray(value)) value.forEach(assertFinite);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(assertFinite);
    };
    assertFinite(metricsNoBoards);
    assertFinite(metricsEmptyBoard);
  }

  // --- verifier verdicts (TICKETBO-3.T3): a verdict round-trips through the
  // vault store onto the task plus a single 'Verify:' system log; a claimant
  // cannot sign off on their own work; an open task carries no verdict ---
  const vfEvidence = 'npm test PASS (commit abc1234def5678)';
  const vfWorker = 'worker-one';
  const vfVerifier = 'verifier-two';
  const verifyImport = await engine.importHandoff({
    markdown: [
      'Ticket 1: Verdict round trip',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Round trip task',
      '',
      'Ticket 2: Self sign-off',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Self sign-off task',
      '',
      'Ticket 3: Open task',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [ ] Open task',
      '',
      'Ticket 4: Closed without delta',
      'Type: Feature',
      'Priority: Medium',
      'Tasks:',
      '- [x] Pre-closed task',
      '',
    ].join('\n'),
    project: 'VFY',
    projectName: 'Verify Board',
    sprintName: 'Verify Sprint',
  });
  assert.deepEqual(verifyImport.tickets.map((row) => row.ticketKey), ['VFY-1', 'VFY-2', 'VFY-3', 'VFY-4']);
  const verifyProjectId = verifyImport.projectId;
  const verifySnapshot = async (ticketKey) => {
    const board = await engine.store.getBoard({ projectId: verifyProjectId, includeLogs: true });
    const ticket = board.tickets.find((row) => row.ticketKey === ticketKey);
    assert.ok(ticket !== undefined, ticketKey + ' is missing from the board');
    const task = ticket.tasks.find((row) => row.taskKey === ticketKey + '.T1');
    assert.ok(task !== undefined, ticketKey + '.T1 is missing from the ticket');
    const verifyLogs = board.logs.filter((log) => log.ticketKey === ticketKey && log.message.startsWith('Verify:'));
    return { board, task, verifyLogs };
  };

  // (a) round trip: an independent verifier signs off a closed task that
  // carries a saved delta; the verdict fields land on the task, exactly one
  // 'Verify:' system log is appended, and a fresh engine over the same vault
  // path reloads all of it from the notes on disk
  await engine.updateTicket({ ticketKey: 'VFY-1', claim: true }, { actor: vfWorker, enforceDelta: true });
  await engine.updateTicket({ ticketKey: 'VFY-1', taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: vfWorker, enforceDelta: true });
  const vfResult = await engine.verifyTask({ ticketKey: 'VFY-1', taskKey: 'T1', verdict: 'pass', evidence: vfEvidence, actor: vfVerifier });
  assert.deepEqual(vfResult, {
    updated: true,
    ticketKey: 'VFY-1',
    taskKey: 'VFY-1.T1',
    verdict: 'pass',
    verifiedBy: vfVerifier,
    verifyEvidence: vfEvidence,
    isDone: true,
  });
  const vfBefore = await verifySnapshot('VFY-1');
  const vfTask = vfBefore.task;
  assert.equal(vfTask.verifiedBy, vfVerifier);
  assert.equal(vfTask.verifyVerdict, 'pass');
  assert.equal(vfTask.verifyEvidence, vfEvidence);
  assert.equal(vfTask.isDone, true);
  assert.ok((vfTask.handoffDelta ?? '').length > 0, 'the saved delta must survive the verdict write');
  assert.equal(vfBefore.verifyLogs.length, 1, 'exactly one Verify log is appended');
  assert.equal(vfBefore.verifyLogs[0].kind, 'system');
  assert.equal(vfBefore.verifyLogs[0].actor, vfVerifier);
  assert.equal(vfBefore.verifyLogs[0].taskKey, 'VFY-1.T1');
  assert.equal(vfBefore.verifyLogs[0].message, 'Verify: VFY-1.T1 pass by ' + vfVerifier);
  // the verdict is persisted in the ticket note itself
  const vfNote = await fs.readFile(path.join(vaultPath, vfBefore.board.project.slug, 'Tickets', 'VFY-1.md'), 'utf8');
  assert.match(vfNote, /verdict="pass"/);
  assert.match(vfNote, /verified_by="verifier-two"/);
  assert.match(vfNote, /evidence="&quot;npm test PASS/);
  // every log kind on the project stays inside the unchanged TicketLogKind enum
  for (const log of vfBefore.board.logs) {
    assert.ok(TicketLogKindSchema.options.includes(log.kind), 'unexpected log kind: ' + log.kind);
  }
  const reloadedEngine = new TicketboardEngine({
    vaultPath,
    runtimeDir: path.join(tmp, 'state-reload'),
    legacyBoardPath: path.join(tmp, 'missing-reload-board.json'),
  });
  const reloadedBoard = await reloadedEngine.store.getBoard({ projectId: verifyProjectId, includeLogs: true });
  const reloadedTicket = reloadedBoard.tickets.find((row) => row.ticketKey === 'VFY-1');
  assert.ok(reloadedTicket !== undefined, 'VFY-1 is missing after reload');
  const reloadedTask = reloadedTicket.tasks.find((row) => row.taskKey === 'VFY-1.T1');
  assert.ok(reloadedTask !== undefined, 'VFY-1.T1 is missing after reload');
  assert.equal(reloadedTask.verifiedBy, vfVerifier);
  assert.equal(reloadedTask.verifyVerdict, 'pass');
  assert.equal(reloadedTask.verifyEvidence, vfEvidence);
  assert.equal(reloadedTask.isDone, true);
  const reloadedVerifyLogs = reloadedBoard.logs.filter((log) => log.message.startsWith('Verify:'));
  assert.equal(reloadedVerifyLogs.length, 1, 'the Verify log survives the reload');
  assert.equal(reloadedVerifyLogs[0].kind, 'system');
  assert.equal(reloadedVerifyLogs[0].actor, vfVerifier);
  assert.equal(reloadedVerifyLogs[0].message, 'Verify: VFY-1.T1 pass by ' + vfVerifier);

  // (b) self-sign-off rejected: the claimant cannot verify their own claim,
  // and the rejected attempt persists no verdict and no Verify log
  await engine.updateTicket({ ticketKey: 'VFY-2', claim: true }, { actor: vfWorker, enforceDelta: true });
  await engine.updateTicket({ ticketKey: 'VFY-2', taskKey: 'T1', isDone: true, handoffDelta: delta }, { actor: vfWorker, enforceDelta: true });
  await assert.rejects(
    engine.verifyTask({ ticketKey: 'VFY-2', taskKey: 'T1', verdict: 'pass', evidence: vfEvidence, actor: vfWorker }),
    (error) => {
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, /must be independent of the worker/);
      return true;
    },
  );
  const vfSelf = await verifySnapshot('VFY-2');
  const vfSelfTask = vfSelf.task;
  assert.equal(vfSelfTask.verifiedBy, undefined);
  assert.equal(vfSelfTask.verifyVerdict, undefined);
  assert.equal(vfSelfTask.verifyEvidence, undefined);
  assert.equal(vfSelf.verifyLogs.length, 0, 'a rejected self-sign-off writes no Verify log');

  // (c) verdict on an open task rejected: only a closed task can carry a
  // verdict, and the rejection persists nothing
  await engine.updateTicket({ ticketKey: 'VFY-3', claim: true }, { actor: vfWorker, enforceDelta: true });
  await assert.rejects(
    engine.verifyTask({ ticketKey: 'VFY-3', taskKey: 'T1', verdict: 'pass', evidence: vfEvidence, actor: vfVerifier }),
    (error) => {
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, /not closed/);
      return true;
    },
  );
  const vfOpen = await verifySnapshot('VFY-3');
  const vfOpenTask = vfOpen.task;
  assert.equal(vfOpenTask.isDone, false);
  assert.equal(vfOpenTask.verifiedBy, undefined);
  assert.equal(vfOpenTask.verifyVerdict, undefined);
  assert.equal(vfOpenTask.verifyEvidence, undefined);
  assert.equal(vfOpen.verifyLogs.length, 0, 'a rejected open-task verdict writes no Verify log');

  // (d) a closed task without a saved handoff delta is also rejected: VFY-4
  // arrives closed through a '- [x]' import line, so it never had a delta
  await assert.rejects(
    engine.verifyTask({ ticketKey: 'VFY-4', taskKey: 'T1', verdict: 'pass', evidence: vfEvidence, actor: vfVerifier }),
    (error) => {
      assert.equal(error.code, 'VALIDATION_ERROR');
      assert.match(error.message, /no saved handoff delta/);
      return true;
    },
  );
  const vfNoDelta = await verifySnapshot('VFY-4');
  const vfNoDeltaTask = vfNoDelta.task;
  assert.equal(vfNoDeltaTask.isDone, true);
  assert.equal(vfNoDeltaTask.verifiedBy, undefined);
  assert.equal(vfNoDeltaTask.verifyVerdict, undefined);
  assert.equal(vfNoDeltaTask.verifyEvidence, undefined);
  assert.equal(vfNoDelta.verifyLogs.length, 0, 'a rejected no-delta verdict writes no Verify log');
  // --- vault path resolution (VIBEBOAR-2.T5): env override, home-relative
  // fallback, and no hardcoded personal-drive default in runtime code ---
  const homeVault = path.join(os.homedir(), 'Vibeboard-DSH');
  // (a) env override: VIBEBOARD_VAULT_PATH wins and is trimmed; empty,
  // whitespace-only, and non-string values fall back to the home default
  assert.equal(defaultVaultPath({ VIBEBOARD_VAULT_PATH: 'C:/demo/env-vault' }), 'C:/demo/env-vault');
  assert.equal(defaultVaultPath({ VIBEBOARD_VAULT_PATH: '  C:/demo/env-vault  ' }), 'C:/demo/env-vault');
  for (const blankEnv of [{}, { VIBEBOARD_VAULT_PATH: '' }, { VIBEBOARD_VAULT_PATH: '   ' }, { VIBEBOARD_VAULT_PATH: 42 }, { VIBEBOARD_VAULT_PATH: null }]) {
    assert.equal(defaultVaultPath(blankEnv), homeVault);
  }
  // the constructor honours the env fallback, and an explicit vaultPath still wins
  const envVault = path.join(tmp, 'env-vault');
  const envEngine = new TicketboardEngine({ env: { VIBEBOARD_VAULT_PATH: envVault }, runtimeDir: path.join(tmp, 'state-env'), legacyBoardPath: path.join(tmp, 'missing-env-board.json') });
  assert.equal(envEngine.vaultPath, path.resolve(envVault));
  const explicitEngine = new TicketboardEngine({ vaultPath, env: { VIBEBOARD_VAULT_PATH: envVault }, runtimeDir: path.join(tmp, 'state-explicit'), legacyBoardPath: path.join(tmp, 'missing-explicit-board.json') });
  assert.equal(explicitEngine.vaultPath, path.resolve(vaultPath));
  // (b) home-relative fallback: absolute, ends with Vibeboard-DSH
  assert.ok(path.isAbsolute(homeVault));
  assert.ok(homeVault.endsWith('Vibeboard-DSH'));
  // (c) no hardcoded drive default: the empty-env and blank-env results equal
  // the home vault exactly
  for (const value of [defaultVaultPath({}), defaultVaultPath({ VIBEBOARD_VAULT_PATH: '   ' })]) {
    assert.equal(value, homeVault);
  }
  // static guard: runtime code and the bundle patch carry no drive-qualified
  // paths, and the patch sets no vaultPath of its own
  const drivePathPattern = /(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/m;
  for (const file of ['engine.js', 'index.js', 'migration.js', 'views.js', 'client.js', 'metrics.js', 'cordis.patch.yml']) {
    const text = await fs.readFile(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, drivePathPattern, file + ' carries a hardcoded drive-qualified path');
  }
  const patchText = await fs.readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(patchText, /vaultPath\s*:/, 'cordis.patch.yml must not set vaultPath');

  console.log('ENGINE OK');
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
