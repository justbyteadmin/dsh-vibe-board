import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vibeboard-host-'));
const vaultPath = path.join(tmp, 'vault');
const runtimeDir = path.join(tmp, 'state');
const legacyBoardPath = path.join(tmp, 'missing-board.json');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, message, timeoutMs = 6000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting: ' + message);
    await sleep(60);
  }
}

let sessionCounter = 0;
let failNextCreate = false;
const freshSessions = [];
const warnings = [];
const modelCatalog = {
  default: { provider: 'deepseek-account', model: 'deepseek-flash' },
  groups: [
    { id: 'deepseek-account', name: 'DeepSeek account', models: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
      { id: 'deepseek-pro', name: 'DeepSeek Pro' },
    ] },
    { id: 'polystrata', name: 'Polystrata', models: [{ id: 'qwen4-35b', name: 'Qwen4' }] },
  ],
};
const workspaces = [
  { id: 'ws-default', title: 'default-workspace', path: 'C:\\demo\\default-workspace' },
  { id: 'ws-ticketboard', title: 'ticketboard', path: 'C:\\demo\\ticketboard' },
];
const sessionController = {
  async create(request) {
    if (failNextCreate) { failNextCreate = false; throw new Error('simulated session create failure'); }
    sessionCounter += 1;
    const sessionId = 'session-' + String(sessionCounter);
    const record = { sessionId, create: request, selectedModels: [], title: null, prompts: [] };
    record.agent = { session: { id: sessionId, header: { cwd: '', title: null } }, model: { select(selection) { record.selectedModels.push(selection); } } };
    freshSessions.push(record);
    return { sessionId };
  },
  async resolveAgent(sessionId) {
    const record = freshSessions.find((row) => row.sessionId === sessionId);
    if (!record) return { error: { code: 'session/not-found', message: 'no session ' + sessionId } };
    return { agent: record.agent };
  },
  async rename(request) { const record = freshSessions.find((row) => row.sessionId === request.sessionId); if (record) record.title = request.title; return { title: request.title }; },
  async prompt(request) { const record = freshSessions.find((row) => row.sessionId === request.sessionId); if (!record) throw new Error('no session ' + request.sessionId); record.prompts.push(request); return { accepted: true }; },
  async cancel(request) { const record = freshSessions.find((row) => row.sessionId === request.sessionId); if (!record) throw Object.assign(new Error('no session ' + request.sessionId), { code: 'session/not-found' }); record.cancelled = true; return { accepted: true }; },
};
const modelController = { async catalog() { return modelCatalog; } };
const workspaceRegistry = {
  list() { return workspaces; },
  async resolveByPath(value) { const wanted = String(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); return workspaces.find((row) => row.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === wanted); },
};
const llm = { async resolveCallConfig(config) { return config; } };

let tools = new Map();
let route = null;
let disposers = [];
function makeHost() {
  tools = new Map();
  route = null;
  disposers = [];
  const ctx = {
    logger: { warn: (message) => warnings.push(String(message)) },
    effect(factory) { const out = factory(); if (typeof out === 'function') disposers.push(out); return out; },
    tools: { register(definition) { if (tools.has(definition.name)) throw new Error('duplicate tool ' + definition.name); tools.set(definition.name, definition); return () => tools.delete(definition.name); } },
    inject(_deps, callback) {
      const inner = {
        effect(factory) { const out = factory(); if (typeof out === 'function') disposers.push(out); return out; },
        sessionController, modelController, workspaceRegistry, llm,
        webServer: { register(spec) { route = spec.handler; return () => { route = null; }; } },
      };
      callback(inner);
    },
  };
  apply(ctx, { vaultPath, runtimeDir, legacyBoardPath });
  return { dispose() { for (const dispose of disposers.splice(0)) { try { dispose(); } catch {} } } };
}

function makeResponse() {
  const res = { statusCode: 0, headers: null, body: '', writeHead(s, h) { res.statusCode = s; res.headers = h; }, end(b) { res.body = b; } };
  return res;
}
async function call(method, url, body) {
  const request = { method, url, on(event, handler) { if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body))); if (event === 'end') setTimeout(handler, 0); if (event === 'error') {} } };
  const response = makeResponse();
  await route(request, response);
  return JSON.parse(response.body);
}
const tool = (name) => { const found = tools.get(name); if (!found) throw new Error('missing tool ' + name); return found; };
const delta = 'Changed: a.ts\nContracts: unchanged\nVerified: npm test PASS (commit abc1234def5678)\nNext/Caveats: None';

let host = makeHost();
try {
  assert.deepEqual([...tools.keys()].sort(), ['vibeboard_blocker','vibeboard_board','vibeboard_import','vibeboard_metrics','vibeboard_project','vibeboard_pull','vibeboard_spec','vibeboard_sprint','vibeboard_update','vibeboard_verify'].sort());
  for (const def of tools.values()) { assert.equal(typeof def.execute, 'function'); assert.ok(def.description.length > 20); assert.equal(typeof def.output.render, 'function'); }
  let board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.ok, true);
  assert.equal(board.value.projects.length, 0);
  const migration = await call('GET', '/vibeboard/api/migration');
  assert.equal(migration.ok, true);
  assert.equal(migration.value.available, false);

  const markdown = [
    'Ticket 1: Pulled ticket',
    'Type: Feature',
    'Priority: High',
    'Blocked By: None',
    'Files: a.ts',
    'Context: ~54k = 25k fixed + 22k files + 7k verify',
    'Precheck: a.ts exists',
    'Tasks:',
    '- [ ] First task',
    '  Verify: node --test first.test.mjs',
    '- [ ] Second task',
    '  Verify: node --test second.test.mjs',
    'Verify: npm test',
    'Guard: one task per session',
    '',
  ].join('\n');
  const imported = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown, project: 'PULL', projectName: 'Pull Board', sprintName: 'S1', sprintGoal: 'Pull everything', repoPath: workspaces[1].path } });
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const firstKey = imported.value.tickets[0].ticketKey;
  assert.equal(firstKey, 'PULL-1');
  board = await call('GET', '/vibeboard/api/board?includeCompleted=1');
  assert.equal(board.value.tickets[0].context, '~54k = 25k fixed + 22k files + 7k verify');
  const options = await call('GET', '/vibeboard/api/pull-options?project=PULL');
  assert.equal(options.ok, true);
  assert.equal(options.value.defaultWorkspaceId, 'ws-ticketboard');
  assert.equal(options.value.defaultModel.provider, 'deepseek-account');
  assert.equal(options.value.defaultModel.model, 'deepseek-flash');

  const sessionsBeforeStart = freshSessions.length;
  const started = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: firstKey } });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(freshSessions.length, sessionsBeforeStart + 1);
  const firstSession = freshSessions.at(-1);
  assert.equal(firstSession.create.workspaceId, 'ws-ticketboard');
  assert.equal(firstSession.selectedModels[0].provider, 'deepseek-account');
  assert.equal(firstSession.selectedModels[0].model, 'deepseek-flash');
  assert.match(firstSession.prompts[0].content[0].text, /Work only on PULL-1\.T1/);
  assert.match(firstSession.title, /^Pull PULL-1\.T1/);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].currentTask, 'PULL-1.T1');

  const activeConflict = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: firstKey } });
  assert.equal(activeConflict.ok, false);
  assert.equal(activeConflict.error.code, 'PULL_ACTIVE');

  const countBeforeBad = freshSessions.length;
  await assert.rejects(tool('vibeboard_update').execute({ ticketKey: firstKey, taskKey: 'T1', isDone: true }, {}), (error) => error.code === 'VALIDATION_ERROR');
  assert.equal(freshSessions.length, countBeforeBad);
  const closed1 = await tool('vibeboard_update').execute({ ticketKey: firstKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(closed1.updated, true);
  assert.equal(freshSessions.length, countBeforeBad + 1);
  // TICKETBO-4.T1: PULL-1's T1 carries a task-level Verify, so closing T1 opens
  // a fresh verifier session titled 'Verify PULL-1.T1' instead of the next task's session.
  const verifierSession = freshSessions.at(-1);
  assert.equal(verifierSession.title, 'Verify PULL-1.T1');
  assert.ok(verifierSession.prompts[0].content[0].text.includes('Task under verification: PULL-1.T1'));
  assert.ok(verifierSession.prompts[0].content[0].text.includes('vibeboard_verify'));
  assert.ok(verifierSession.prompts[0].content[0].text.includes('NEVER edit code'));
  assert.ok(verifierSession.prompts[0].content[0].text.includes('abc1234def5678'));
  assert.ok(verifierSession.prompts[0].content[0].text.includes('node --test first.test.mjs'));
  assert.ok(verifierSession.prompts[0].content[0].text.includes('(deferred until the final task; do not run)'));

  const added = await tool('vibeboard_update').execute({ ticketKey: firstKey, addTask: 'Late corrective task' }, {});
  assert.equal(added.addedTask.taskKey, 'T3');
  const secondMarkdown = ['Ticket 1: Late new ticket','Type: Feature','Priority: Medium','Tasks:','- [ ] Should wait for a future pull',''].join('\n');
  const lateImport = await tool('vibeboard_import').execute({ markdown: secondMarkdown, project: 'PULL', sprintName: 'S1' }, {});
  assert.equal(lateImport.tickets[0].ticketKey, 'PULL-2');
  assert.equal(freshSessions.length, countBeforeBad + 1, 'a ticket added after pull start must not open a session');
  const closed2 = await tool('vibeboard_update').execute({ ticketKey: firstKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(closed2.updated, true);
  // The Pull waits on the T1 verifier session, so closing another task must not
  // open a second session, and the open verifier is never re-opened.
  assert.equal(freshSessions.length, countBeforeBad + 1);
  const closed3 = await tool('vibeboard_update').execute({ ticketKey: firstKey, taskKey: 'T3', isDone: true, handoffDelta: delta }, {});
  assert.equal(closed3.updated, true);
  assert.equal(freshSessions.length, countBeforeBad + 1, 'completion of the frozen ticket list must not pull a later ticket');
  board = await call('GET', '/vibeboard/api/board?includeCompleted=1');
  // Verdict routing (pass advances / fail reopens) is TICKETBO-4.T2; until then
  // the Pull stays active on the verifier session instead of completing.
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].currentTask, 'PULL-1.T1');
  assert.equal(board.value.pulls[0].verifyingTaskRef, 'PULL-1.T1');
  assert.equal(board.value.tickets.find((row) => row.ticketKey === 'PULL-1').status, 'done');
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  // DoR gate (TICKETBO-2.T2): PULL-2 was imported without verify/contracts, so
  // the ready import lands in backlog instead.
  assert.equal(board.value.tickets.find((row) => row.ticketKey === 'PULL-2').status, 'backlog');
  assert.equal(board.value.tickets.find((row) => row.ticketKey === 'PULL-2').doneCount, 0);

  // Whole-sprint pull: one fresh session per task, in ticket order, with stored choices.
  const sprintMarkdown = [
    'Ticket 1: Sprint first','Type: Feature','Priority: Medium','Tasks:','- [ ] Sprint first task','Verify: test','',
    'Ticket 2: Sprint second','Type: Feature','Priority: Medium','Tasks:','- [ ] Sprint second task','Verify: test','',
  ].join('\n');
  const sprintImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: sprintMarkdown, project: 'PULL', sprintName: 'S2', sprintGoal: 'Whole sprint' } });
  assert.equal(sprintImport.ok, true, JSON.stringify(sprintImport));
  const sprintKeys = sprintImport.value.tickets.map((row) => row.ticketKey);
  const beforeSprint = freshSessions.length;
  const sprintStarted = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', sprint: sprintImport.value.sprintId, workspaceId: 'ws-default', provider: 'polystrata', model: 'qwen4-35b' } });
  assert.equal(sprintStarted.ok, true, JSON.stringify(sprintStarted));
  assert.equal(freshSessions.length, beforeSprint + 1);
  assert.match(freshSessions.at(-1).prompts[0].content[0].text, new RegExp('Work only on ' + sprintKeys[0] + '\\.T1'));
  assert.equal(freshSessions.at(-1).create.workspaceId, 'ws-default');
  const humanClose1 = await call('POST', '/vibeboard/api/op', { op: 'ticket', payload: { ticketKey: sprintKeys[0], taskKey: 'T1', isDone: true, handoffDelta: delta } });
  assert.equal(humanClose1.ok, true, JSON.stringify(humanClose1));
  assert.equal(freshSessions.length, beforeSprint + 2);
  // TICKETBO-4.T1: each sprint ticket has one task, so that task is the final
  // task and closing it opens its ticket-level verifier before the next ticket.
  assert.equal(freshSessions.at(-1).title, 'Verify ' + sprintKeys[0] + '.T1');
  assert.ok(freshSessions.at(-1).prompts[0].content[0].text.includes('Task under verification: ' + sprintKeys[0] + '.T1'));
  assert.equal(freshSessions.at(-1).selectedModels[0].model, 'qwen4-35b');
  const humanClose2 = await call('POST', '/vibeboard/api/op', { op: 'ticket', payload: { ticketKey: sprintKeys[1], taskKey: 'T1', isDone: true, handoffDelta: delta } });
  assert.equal(humanClose2.ok, true, JSON.stringify(humanClose2));
  assert.equal(freshSessions.length, beforeSprint + 2, 'the open verifier session holds the Pull until verdict routing (TICKETBO-4.T2)');
  board = await call('GET', '/vibeboard/api/board?includeCompleted=1');
  assert.equal(board.value.pulls.length, 1);
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });

  // Failure while opening the next session pauses the run; resume opens the next task only after Retry.
  const failureMarkdown = [
    'Ticket 1: Failure handling','Type: Feature','Priority: Medium','Tasks:',
    '- [ ] First failure task','  Verify: node --test failure-one.mjs',
    '- [ ] Second failure task','  Verify: node --test failure-two.mjs',
    'Verify: test','',
  ].join('\n');
  const failureImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: failureMarkdown, project: 'PULL', sprintName: 'S3' } });
  const failureKey = failureImport.value.tickets[0].ticketKey;
  const failureStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: failureKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(failureStart.ok, true, JSON.stringify(failureStart));
  const beforeFailure = freshSessions.length;
  failNextCreate = true;
  const closedDuringFailure = await tool('vibeboard_update').execute({ ticketKey: failureKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(closedDuringFailure.updated, true);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].status, 'paused');
  assert.equal(board.value.pulls[0].error.code, 'PULL_FAILED');
  assert.equal(freshSessions.length, beforeFailure);
  const resumed = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(freshSessions.length, beforeFailure + 1);
  // TICKETBO-4.T1: resume re-attempts the verifier session for the closed T1
  // (the failed open never set the verifying marker), not the next task.
  assert.equal(freshSessions.at(-1).title, 'Verify ' + failureKey + '.T1');
  assert.ok(freshSessions.at(-1).prompts[0].content[0].text.includes('Task under verification: ' + failureKey + '.T1'));
  const cancelled = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const sessionsAfterCancel = freshSessions.length;
  await tool('vibeboard_update').execute({ ticketKey: failureKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(freshSessions.length, sessionsAfterCancel, 'cancelled pull must not schedule another session');

  // Restart while a task is live: reapply reattaches without opening a duplicate session.
  const recoveryMarkdown = ['Ticket 1: Recovery','Type: Feature','Priority: Medium','Tasks:','- [ ] Recovery first','- [ ] Recovery second','Verify: test',''].join('\n');
  const recoveryImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: recoveryMarkdown, project: 'PULL', sprintName: 'S4' } });
  const recoveryKey = recoveryImport.value.tickets[0].ticketKey;
  const recoveryStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: recoveryKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(recoveryStart.ok, true, JSON.stringify(recoveryStart));
  const recoverySessionId = freshSessions.at(-1).sessionId;
  const beforeRestart = freshSessions.length;
  host.dispose();
  await sleep(100);
  host = makeHost();
  await sleep(350);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].status, 'active');
  assert.equal(board.value.pulls[0].sessionId, recoverySessionId);
  assert.equal(freshSessions.length, beforeRestart, 'restart reattach must not duplicate the session');

  // If the recorded session is gone after restart, recovery pauses and resume creates exactly one replacement.
  const index = freshSessions.findIndex((row) => row.sessionId === recoverySessionId);
  assert.ok(index >= 0);
  freshSessions.splice(index, 1);
  host.dispose();
  await sleep(100);
  host = makeHost();
  await sleep(350);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'paused');
  assert.equal(board.value.pulls[0].error.code, 'PULL_SESSION_MISSING');
  assert.equal(freshSessions.length, beforeRestart - 1);
  const replacement = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(replacement.ok, true, JSON.stringify(replacement));
  assert.equal(freshSessions.length, beforeRestart);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'active');
  assert.notEqual(board.value.pulls[0].sessionId, recoverySessionId);
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  await tool('vibeboard_update').execute({ ticketKey: recoveryKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});

  // TICKETBO-4.T3: verifier restart recovery. A Pull that owns a verifier
  // session for a closed task re-attaches to the same live session after a
  // host restart (no duplicate), pauses with PULL_SESSION_MISSING when the
  // recorded verifier session is dead (no auto-replacement during recovery),
  // and a human resume then opens exactly one fresh verifier for the same task.
  const verifyRestartMarkdown = [
    'Ticket 1: Verify restart','Type: Feature','Priority: Medium','Tasks:',
    '- [ ] Verify restart first','  Verify: node --test restart-one.mjs',
    '- [ ] Verify restart second','  Verify: node --test restart-two.mjs',
    'Verify: npm test','',
  ].join('\n');
  const verifyRestartImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: verifyRestartMarkdown, project: 'PULL', sprintName: 'S7' } });
  assert.equal(verifyRestartImport.ok, true, JSON.stringify(verifyRestartImport));
  const verifyRestartKey = verifyRestartImport.value.tickets[0].ticketKey;
  const verifyRestartStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: verifyRestartKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(verifyRestartStart.ok, true, JSON.stringify(verifyRestartStart));
  const verifyRestartClose = await tool('vibeboard_update').execute({ ticketKey: verifyRestartKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(verifyRestartClose.updated, true);
  const vrVerifier = freshSessions.at(-1);
  assert.equal(vrVerifier.title, 'Verify ' + verifyRestartKey + '.T1');
  const vrVerifierId = vrVerifier.sessionId;
  const vrBefore = freshSessions.length;
  // Restart with the verifier still live: the Pull re-attaches to the same
  // recorded session and stays active; recovery must not open a duplicate.
  host.dispose();
  await sleep(100);
  host = makeHost();
  await sleep(350);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].status, 'active');
  assert.equal(board.value.pulls[0].sessionId, vrVerifierId);
  assert.equal(board.value.pulls[0].verifyingTaskRef, verifyRestartKey + '.T1');
  assert.equal(freshSessions.length, vrBefore, 'a live verifier must re-attach without a duplicate session');
  // Restart with the recorded verifier session dead: recovery pauses the Pull
  // with PULL_SESSION_MISSING and must not open a replacement by itself.
  const vrDeadIndex = freshSessions.findIndex((row) => row.sessionId === vrVerifierId);
  assert.ok(vrDeadIndex >= 0);
  freshSessions.splice(vrDeadIndex, 1);
  host.dispose();
  await sleep(100);
  host = makeHost();
  await sleep(350);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls.length, 1);
  assert.equal(board.value.pulls[0].status, 'paused');
  assert.equal(board.value.pulls[0].error.code, 'PULL_SESSION_MISSING');
  assert.equal(freshSessions.length, vrBefore - 1, 'recovery must not auto-open a replacement verifier');
  // A human resume opens exactly one fresh verifier for the same task: same
  // title, verifier prompt, and workspace/model as the run.
  const vrResume = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(vrResume.ok, true, JSON.stringify(vrResume));
  assert.equal(freshSessions.length, vrBefore, 'resume must open exactly one fresh verifier session');
  const vrFresh = freshSessions.at(-1);
  assert.equal(vrFresh.title, 'Verify ' + verifyRestartKey + '.T1');
  assert.ok(vrFresh.prompts[0].content[0].text.includes('Task under verification: ' + verifyRestartKey + '.T1'));
  assert.ok(vrFresh.prompts[0].content[0].text.includes('vibeboard_verify'));
  assert.ok(vrFresh.prompts[0].content[0].text.includes('NEVER edit code'));
  assert.equal(vrFresh.create.workspaceId, 'ws-default');
  assert.equal(vrFresh.selectedModels[0].model, 'deepseek-flash');
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'active');
  assert.equal(board.value.pulls[0].sessionId, vrFresh.sessionId);
  assert.equal(board.value.pulls[0].verifyingTaskRef, verifyRestartKey + '.T1');
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
 
  // TICKETBO-4.T3 stale-marker gap: when a human reopens the task of a paused
  // verifying Pull and resumes, the worker fallback must not inherit the stale
  // verifier marker - otherwise the worker's later close would be misread as a
  // live verifier session and the Pull would wait on it instead of verifying.
  const vrStaleMarkdown = [
    'Ticket 1: Verify stale marker','Type: Feature','Priority: Medium','Tasks:',
    '- [ ] Stale marker task','  Verify: node --test stale-one.mjs',
    '- [ ] Stale marker second','  Verify: node --test stale-two.mjs',
    'Verify: npm test','',
  ].join('\n');
  const vrStaleImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: vrStaleMarkdown, project: 'PULL', sprintName: 'S8' } });
  assert.equal(vrStaleImport.ok, true, JSON.stringify(vrStaleImport));
  const vrStaleKey = vrStaleImport.value.tickets[0].ticketKey;
  const vrStaleStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: vrStaleKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(vrStaleStart.ok, true, JSON.stringify(vrStaleStart));
  const vrStaleClose = await tool('vibeboard_update').execute({ ticketKey: vrStaleKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(vrStaleClose.updated, true);
  const vrStaleVerifier = freshSessions.at(-1);
  assert.equal(vrStaleVerifier.title, 'Verify ' + vrStaleKey + '.T1');
  freshSessions.splice(freshSessions.findIndex((row) => row.sessionId === vrStaleVerifier.sessionId), 1);
  host.dispose();
  await sleep(100);
  host = makeHost();
  await sleep(350);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'paused');
  assert.equal(board.value.pulls[0].error.code, 'PULL_SESSION_MISSING');
  // A human reopens the task (the board requires a delta for a reopen) and
  // resumes: the fallback opens a worker session and drops the stale marker.
  const vrStaleReopen = await tool('vibeboard_update').execute({ ticketKey: vrStaleKey, taskKey: 'T1', isDone: false, handoffDelta: delta, forceOverride: true, forceOverrideReason: 'restart recovery test: a human reopened the task to redo the work' }, {});
  assert.equal(vrStaleReopen.updated, true);
  const vrStaleResume = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(vrStaleResume.ok, true, JSON.stringify(vrStaleResume));
  const vrStaleWorker = freshSessions.at(-1);
  assert.match(vrStaleWorker.title, /^Pull /);
  assert.ok(vrStaleWorker.prompts[0].content[0].text.includes('Work only on ' + vrStaleKey + '.T1'));
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'active');
  assert.equal(board.value.pulls[0].sessionId, vrStaleWorker.sessionId);
  assert.equal(board.value.pulls[0].verifyingTaskRef, null, 'resume must drop the stale verifier marker when opening a worker session');
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  await tool('vibeboard_update').execute({ ticketKey: verifyRestartKey, taskKey: 'T2', isDone: true, handoffDelta: delta });
  await tool('vibeboard_update').execute({ ticketKey: vrStaleKey, taskKey: 'T1', isDone: true, handoffDelta: delta });
  await tool('vibeboard_update').execute({ ticketKey: vrStaleKey, taskKey: 'T2', isDone: true, handoffDelta: delta });

  // Explicit Stop session aborts the current DSH session and pauses; Resume starts a fresh session for the same open task.
  const stopMarkdown = ['Ticket 1: Stop session','Type: Feature','Priority: Medium','Tasks:','- [ ] Stop this session task','- [ ] After stop task','Verify: test',''].join('\n');
  const stopImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: stopMarkdown, project: 'PULL', sprintName: 'S6' } });
  const stopKey = stopImport.value.tickets[0].ticketKey;
  const stopStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: stopKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(stopStart.ok, true, JSON.stringify(stopStart));
  const stoppedRecord = freshSessions.at(-1);
  const beforeStopResume = freshSessions.length;
  const stopped = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'stop-session' } });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stoppedRecord.cancelled, true);
  board = await call('GET', '/vibeboard/api/board');
  assert.equal(board.value.pulls[0].status, 'paused');
  assert.equal(board.value.pulls[0].error.code, 'PULL_SESSION_STOPPED');
  const stopResumed = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(stopResumed.ok, true, JSON.stringify(stopResumed));
  assert.equal(freshSessions.length, beforeStopResume + 1);
  assert.match(freshSessions.at(-1).prompts[0].content[0].text, new RegExp('Work only on ' + stopKey + '\\.T1'));
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  await tool('vibeboard_update').execute({ ticketKey: stopKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});

  // A valid Obsidian checkbox edit (external file write) logs a human completion and advances the active Pull.
  const watchMarkdown = ['Ticket 1: Watched ticket','Type: Feature','Priority: Medium','Tasks:','- [ ] Edit me in Obsidian','- [ ] Next watched task','Verify: test',''].join('\n');
  const watchImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: watchMarkdown, project: 'PULL', sprintName: 'S5' } });
  const watchKey = watchImport.value.tickets[0].ticketKey;
  const watchStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: watchKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(watchStart.ok, true, JSON.stringify(watchStart));
  const sessionsBeforeWatch = freshSessions.length;
  const notePath = path.join(vaultPath, 'pull-board', 'Tickets', watchKey + '.md');
  const note = await fs.readFile(notePath, 'utf8');
  const changed = note.replace('- [ ] **' + watchKey + '.T1**', '- [x] **' + watchKey + '.T1**');
  assert.notEqual(changed, note);
  await fs.writeFile(notePath, changed, 'utf8');
  await waitFor(async () => freshSessions.length >= sessionsBeforeWatch + 1, 'Obsidian edit should advance the live Pull');
  assert.match(freshSessions.at(-1).prompts[0].content[0].text, new RegExp('Work only on ' + watchKey + '\\.T2'));
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  const finalBoard = await call('GET', '/vibeboard/api/board?includeCompleted=1');
  assert.equal(finalBoard.ok, true);

  // HTTP route: delete a non-empty sprint, then delete the entire project. The
  // project delete cancels any live Pull that belongs to that project.
  const dropMarkdown = ['Ticket 1: Drop sprint ticket','Type: Feature','Priority: Medium','Tasks:','- [ ] Drop task','Verify: test',''].join('\n');
  const dropImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: dropMarkdown, project: 'DROP', projectName: 'Drop Board', sprintName: 'Drop Sprint' } });
  assert.equal(dropImport.ok, true, JSON.stringify(dropImport));
  const wrongSprintDelete = await call('POST', '/vibeboard/api/op', { op: 'sprint', payload: { action: 'delete', project: 'DROP', sprint: 'Drop Sprint', ticketAction: 'delete_tickets', confirmName: 'Wrong' } });
  assert.equal(wrongSprintDelete.ok, false);
  assert.equal(wrongSprintDelete.error.code, 'CONFIRM_NAME_MISMATCH');
  const deletedSprint = await call('POST', '/vibeboard/api/op', { op: 'sprint', payload: { action: 'delete', project: 'DROP', sprint: 'Drop Sprint', ticketAction: 'delete_tickets', confirmName: 'Drop Sprint' } });
  assert.equal(deletedSprint.ok, true, JSON.stringify(deletedSprint));
  assert.equal(deletedSprint.value.deletedTickets, 1);
  let dropBoard = await call('GET', '/vibeboard/api/board?project=DROP&includeCompleted=1');
  assert.equal(dropBoard.value.sprints.length, 0);
  assert.equal(dropBoard.value.tickets.length, 0);
  assert.ok(dropBoard.value.projects.some((row) => row.key === 'DROP'));

  const dropReplacement = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: dropMarkdown, project: 'DROP', sprintName: 'Second Sprint' } });
  const replacementKey = dropReplacement.value.tickets[0].ticketKey;
  const dropPull = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: replacementKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(dropPull.ok, true, JSON.stringify(dropPull));
  const wrongProjectDelete = await call('POST', '/vibeboard/api/op', { op: 'project', payload: { action: 'delete', project: 'DROP', confirmName: 'Wrong Board' } });
  assert.equal(wrongProjectDelete.ok, false);
  assert.equal(wrongProjectDelete.error.code, 'CONFIRM_NAME_MISMATCH');
  const deletedProject = await call('POST', '/vibeboard/api/op', { op: 'project', payload: { action: 'delete', project: 'DROP', confirmName: 'Drop Board' } });
  assert.equal(deletedProject.ok, true, JSON.stringify(deletedProject));
  assert.equal(deletedProject.value.deleted, true);
  assert.equal(deletedProject.value.projectName, 'Drop Board');
  assert.equal(deletedProject.value.deletedTickets, 1);
  assert.equal(deletedProject.value.deletedSprints, 1);
  assert.equal(typeof deletedProject.value.cancelledPullId, 'string');
  dropBoard = await call('GET', '/vibeboard/api/board?project=DROP');
  assert.equal(dropBoard.ok, true);
  assert.ok(!dropBoard.value.projects.some((row) => row.key === 'DROP'));
  const runtimeAfterDrop = JSON.parse(await fs.readFile(path.join(runtimeDir, 'runtime.json'), 'utf8'));
  assert.equal(runtimeAfterDrop.activeRun, null);
  assert.equal(runtimeAfterDrop.history.at(-1).status, 'cancelled');
  assert.equal(runtimeAfterDrop.history.at(-1).error.code, 'PROJECT_DELETED');
  await assert.rejects(fs.access(path.join(vaultPath, 'drop-board')), { code: 'ENOENT' });

  // Model-callable project tool covers create/rename/delete and rejects a wrong confirmation.
  const createdToolProject = await tool('vibeboard_project').execute({ action: 'create', name: 'Tool Board', key: 'TOOL' }, {});
  assert.equal(createdToolProject.project.key, 'TOOL');
  await tool('vibeboard_import').execute({ markdown: dropMarkdown, project: 'TOOL', sprintName: 'Tool Sprint' }, {});
  const renamedToolProject = await tool('vibeboard_project').execute({ action: 'rename', project: 'TOOL', name: 'Renamed Tool Board' }, {});
  assert.equal(renamedToolProject.project.name, 'Renamed Tool Board');
  await assert.rejects(
    tool('vibeboard_project').execute({ action: 'delete', project: 'TOOL', confirmName: 'Tool Board' }, {}),
    (error) => error.code === 'CONFIRM_NAME_MISMATCH',
  );
  const deletedToolProject = await tool('vibeboard_project').execute({ action: 'delete', project: 'TOOL', confirmName: 'Renamed Tool Board' }, {});
  assert.equal(deletedToolProject.deleted, true);
  assert.equal(deletedToolProject.deletedTickets, 1);
  assert.equal(deletedToolProject.deletedSprints, 1);
  const noToolProject = await call('GET', '/vibeboard/api/board?project=TOOL');
  assert.ok(!noToolProject.value.projects.some((row) => row.key === 'TOOL'));

  // A project deleted outside the host (for example its folder removed in
  // Obsidian) leaves runtime.activeRun orphaned. Starting a new Pull must
  // retire that run into history instead of failing on PULL_ACTIVE forever.
  const orphanMarkdown = ['Ticket 1: Orphaned pull ticket', 'Type: Feature', 'Priority: Medium', 'Tasks:', '- [ ] Orphan task', ''].join('\n');
  const orphanImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: orphanMarkdown, project: 'ORPH', projectName: 'Orphan Board', sprintName: 'Orphan sprint' } });
  assert.equal(orphanImport.ok, true, JSON.stringify(orphanImport));
  const orphanKey = orphanImport.value.tickets[0].ticketKey;
  const orphanStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: orphanKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(orphanStart.ok, true, JSON.stringify(orphanStart));
  const orphanPullId = orphanStart.value.pull.id;
  await fs.rm(path.join(vaultPath, 'orphan-board'), { recursive: true, force: true });
  const freshMarkdown = ['Ticket 1: Fresh pull ticket', 'Type: Feature', 'Priority: Medium', 'Tasks:', '- [ ] Fresh task', ''].join('\n');
  const freshImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: freshMarkdown, project: 'FRESH', projectName: 'Fresh Board', sprintName: 'Fresh sprint' } });
  assert.equal(freshImport.ok, true, JSON.stringify(freshImport));
  const freshKey = freshImport.value.tickets[0].ticketKey;
  const freshStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: freshKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(freshStart.ok, true, JSON.stringify(freshStart));
  const orphanRuntime = JSON.parse(await fs.readFile(path.join(runtimeDir, 'runtime.json'), 'utf8'));
  assert.equal(orphanRuntime.activeRun.id, freshStart.value.pull.id);
  const archivedOrphan = orphanRuntime.history.find((row) => row.id === orphanPullId);
  assert.ok(archivedOrphan, 'the orphaned run is archived in history');
  assert.equal(archivedOrphan.status, 'cancelled');
  assert.equal(archivedOrphan.error.code, 'PROJECT_DELETED');
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });

  // TICKETBO-4.T4: host-level verdict-routing coverage for the independent
  // verifier session that TICKETBO-4 inserted between Pull tasks. Each block
  // imports its own project so board queries, note paths, and the shared
  // freshSessions counter stay isolated from the blocks above.

  // Bullets 1 + 3: a verify ticket opens exactly one fresh verifier between
  // tasks; a pass verdict routes the Pull to the next task; the pull completes
  // once no open tasks remain.
  const passMarkdown = [
    'Ticket 1: Verify pass flow','Type: Feature','Priority: Medium',
    'Contracts: host-level verifier contract',
    'Tasks:','- [ ] Pass first task','  Verify: node tools/check-pass-t1.mjs',
    '- [ ] Pass second task','  Verify: node tools/check-pass-t2.mjs',
    'Verify: node tools/check-pass.mjs','',
  ].join('\n');
  const passImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: passMarkdown, project: 'VFP', projectName: 'Verify Pass Board', sprintName: 'VP sprint' } });
  assert.equal(passImport.ok, true, JSON.stringify(passImport));
  const passKey = passImport.value.tickets[0].ticketKey;
  assert.equal(passKey, 'VFP-1');
  const passInitialBoard = await call('GET', '/vibeboard/api/board?project=VFP');
  assert.equal(passInitialBoard.value.tickets[0].tasks[0].verify, 'node tools/check-pass-t1.mjs', 'the board task view exposes task-scoped Verify');
  const passNotePath = path.join(vaultPath, 'verify-pass-board', 'Tickets', passKey + '.md');
  const passStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: passKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(passStart.ok, true, JSON.stringify(passStart));
  // The worker claims the ticket so the claimant is set and independent from the
  // verifier actor recorded below (self-sign-off must be rejected).
  const passClaim = await tool('vibeboard_update').execute({ ticketKey: passKey, claim: true, claimedBy: 'DSH' }, {});
  assert.equal(passClaim.updated, true);
  const passBeforeClose = freshSessions.length;
  const passCloseT1 = await tool('vibeboard_update').execute({ ticketKey: passKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(passCloseT1.updated, true);
  // Bullet 1: closing T1 opens exactly one fresh verifier session, never the T2
  // worker session.
  assert.equal(freshSessions.length, passBeforeClose + 1, 'closing T1 opens exactly the verifier session');
  const passVerifier = freshSessions.at(-1);
  assert.equal(passVerifier.title, 'Verify ' + passKey + '.T1');
  assert.equal(passVerifier.create.workspaceId, 'ws-default');
  assert.equal(passVerifier.selectedModels[0].provider, 'deepseek-account');
  assert.equal(passVerifier.selectedModels[0].model, 'deepseek-flash');
  const passVerifierPrompt = passVerifier.prompts[0].content[0].text;
  assert.ok(passVerifierPrompt.includes('Task under verification: ' + passKey + '.T1'));
  assert.ok(passVerifierPrompt.includes('vibeboard_verify'));
  assert.ok(passVerifierPrompt.includes('NEVER edit code'));
  assert.ok(passVerifierPrompt.includes('abc1234def5678'), 'the verifier prompt cites the delta commit SHA');
  assert.ok(passVerifierPrompt.includes('node tools/check-pass-t1.mjs'), 'the verifier prompt carries the T1 task Verify command');
  assert.ok(!passVerifierPrompt.includes('node tools/check-pass.mjs'), 'the intermediate verifier prompt must not include the final ticket Verify');
  assert.ok(passVerifierPrompt.includes('(deferred until the final task; do not run)'));
  let passBoard = await call('GET', '/vibeboard/api/board?project=VFP');
  assert.equal(passBoard.value.pulls.length, 1);
  assert.equal(passBoard.value.pulls[0].status, 'active');
  assert.equal(passBoard.value.pulls[0].currentTask, passKey + '.T1');
  assert.equal(passBoard.value.pulls[0].verifyingTaskRef, passKey + '.T1');
  // Bullet 3: the pass verdict routes the Pull to the next unblocked task.
  const passVerdict = await tool('vibeboard_verify').execute({ ticketKey: passKey, taskKey: 'T1', verdict: 'pass', evidence: 'T4 pass evidence: check-pass commands green', actor: 'verifier-agent' }, {});
  assert.equal(passVerdict.updated, true);
  assert.equal(passVerdict.verdict, 'pass');
  assert.equal(freshSessions.length, passBeforeClose + 2, 'pass opens exactly the next task worker session');
  const passT2Worker = freshSessions.at(-1);
  assert.ok(passT2Worker.title.startsWith('Pull ' + passKey + '.T2'));
  assert.ok(passT2Worker.prompts[0].content[0].text.includes('Work only on ' + passKey + '.T2'));
  assert.equal(passT2Worker.create.workspaceId, 'ws-default');
  assert.equal(passT2Worker.selectedModels[0].model, 'deepseek-flash');
  passBoard = await call('GET', '/vibeboard/api/board?project=VFP');
  assert.equal(passBoard.value.pulls[0].status, 'active');
  assert.equal(passBoard.value.pulls[0].currentTask, passKey + '.T2');
  assert.equal(passBoard.value.pulls[0].verifyingTaskRef, null);
  // The passed verdict persists on T1. The board ticket view does not expose the
  // verdict fields, so the vault note is the source of truth.
  const passNote = await fs.readFile(passNotePath, 'utf8');
  assert.ok(passNote.includes('verdict="pass"'));
  assert.ok(passNote.includes('verified_by="verifier-agent"'));
  // Closing T2 opens its verifier; passing it completes the pull.
  const passCloseT2 = await tool('vibeboard_update').execute({ ticketKey: passKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(passCloseT2.updated, true);
  assert.equal(freshSessions.at(-1).title, 'Verify ' + passKey + '.T2');
  const passFinalPrompt = freshSessions.at(-1).prompts[0].content[0].text;
  assert.ok(passFinalPrompt.includes('node tools/check-pass-t2.mjs'), 'the final verifier prompt carries the T2 task Verify command');
  assert.ok(passFinalPrompt.includes('node tools/check-pass.mjs'), 'the final verifier prompt carries the final ticket Verify command');
  assert.ok(!passFinalPrompt.includes('(deferred until the final task; do not run)'));
  const passVerdict2 = await tool('vibeboard_verify').execute({ ticketKey: passKey, taskKey: 'T2', verdict: 'pass', evidence: 'T4 pass evidence: check-pass T2 green', actor: 'verifier-agent' }, {});
  assert.equal(passVerdict2.verdict, 'pass');
  passBoard = await call('GET', '/vibeboard/api/board?project=VFP');
  assert.equal(passBoard.value.pulls.length, 0, 'a fully verified pull completes with no open tasks');

  // Bullet 2 + 5 (invariant): a fail verdict reopens the task with the evidence
  // as a comment and pauses the Pull; the one-active-or-paused invariant blocks a
  // second pull until the paused pull is resumed or cancelled.
  const failMarkdown = [
    'Ticket 1: Verify fail flow','Type: Feature','Priority: Medium',
    'Contracts: host-level verifier contract',
    'Tasks:','- [ ] Fail first task','  Verify: node tools/check-fail-t1.mjs',
    '- [ ] Fail second task','  Verify: node tools/check-fail-t2.mjs',
    'Verify: node tools/check-fail.mjs','',
  ].join('\n');
  const failImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: failMarkdown, project: 'VFF', projectName: 'Verify Fail Board', sprintName: 'VF sprint' } });
  assert.equal(failImport.ok, true, JSON.stringify(failImport));
  const failKey = failImport.value.tickets[0].ticketKey;
  assert.equal(failKey, 'VFF-1');
  const failNotePath = path.join(vaultPath, 'verify-fail-board', 'Tickets', failKey + '.md');
  const failStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: failKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(failStart.ok, true, JSON.stringify(failStart));
  const failClaim = await tool('vibeboard_update').execute({ ticketKey: failKey, claim: true, claimedBy: 'DSH' }, {});
  assert.equal(failClaim.updated, true);
  const failBeforeClose = freshSessions.length;
  const failCloseT1 = await tool('vibeboard_update').execute({ ticketKey: failKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(failCloseT1.updated, true);
  assert.equal(freshSessions.length, failBeforeClose + 1, 'closing T1 opens the verifier session');
  assert.equal(freshSessions.at(-1).title, 'Verify ' + failKey + '.T1');
  const failEvidence = 'T4 fail evidence ' + failKey + ': check-fail command exited 1';
  // The claimant (DSH) cannot verify their own work: self-sign-off is rejected.
  await assert.rejects(
    tool('vibeboard_verify').execute({ ticketKey: failKey, taskKey: 'T1', verdict: 'fail', evidence: failEvidence, actor: 'DSH' }, {}),
    (error) => error.code === 'VALIDATION_ERROR',
  );
  const failSessionsBeforeVerdict = freshSessions.length;
  const failVerdict = await tool('vibeboard_verify').execute({ ticketKey: failKey, taskKey: 'T1', verdict: 'fail', evidence: failEvidence, actor: 'verifier-agent' }, {});
  assert.equal(failVerdict.updated, true);
  assert.equal(failVerdict.verdict, 'fail');
  // The fail itself opens no session; it reopens the task and pauses the Pull.
  assert.equal(freshSessions.length, failSessionsBeforeVerdict, 'a fail verdict opens no session');
  let failBoard = await call('GET', '/vibeboard/api/board?project=VFF');
  assert.equal(failBoard.value.pulls.length, 1);
  assert.equal(failBoard.value.pulls[0].status, 'paused');
  assert.equal(failBoard.value.pulls[0].error.code, 'PULL_VERIFY_FAILED');
  assert.equal(failBoard.value.pulls[0].error.details.verdict, 'fail');
  assert.ok(failBoard.value.pulls[0].error.details.evidence.includes(failEvidence));
  assert.equal(failBoard.value.pulls[0].verifyingTaskRef, null);
  assert.equal(failBoard.value.pulls[0].sessionId, null);
  const failTicket = failBoard.value.tickets.find((row) => row.ticketKey === failKey);
  assert.equal(failTicket.tasks.find((row) => row.taskKey === 'T1').isDone, false, 'fail reopens the task');
  // The reopen comment carries the evidence and is attributed to the verifier.
  const failNote = await fs.readFile(failNotePath, 'utf8');
  assert.ok(failNote.includes('Verification failed - reopening for rework. Evidence: ' + failEvidence));
  assert.ok(failNote.includes('`comment` (verifier)'));
  // Bullet 5 invariant: a fail-paused pull blocks a second pull (PULL_ACTIVE).
  const failConflict = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: failKey, workspaceId: 'ws-default' } });
  assert.equal(failConflict.ok, false);
  assert.equal(failConflict.error.code, 'PULL_ACTIVE');
  // Resume opens exactly one fresh worker session for the reopened task.
  const failResume = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'resume' } });
  assert.equal(failResume.ok, true, JSON.stringify(failResume));
  assert.equal(freshSessions.length, failSessionsBeforeVerdict + 1, 'resume opens exactly one worker session');
  const failWorker = freshSessions.at(-1);
  assert.ok(failWorker.title.startsWith('Pull '));
  assert.ok(failWorker.prompts[0].content[0].text.includes('Work only on ' + failKey + '.T1'));
  failBoard = await call('GET', '/vibeboard/api/board?project=VFF');
  assert.equal(failBoard.value.pulls[0].status, 'active');
  assert.equal(failBoard.value.pulls[0].currentTask, failKey + '.T1');
  assert.equal(failBoard.value.pulls[0].verifyingTaskRef, null);
  // Bullet 5 invariant: after cancel, starting a new pull is allowed again.
  const failCancel = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  assert.equal(failCancel.ok, true, JSON.stringify(failCancel));
  assert.equal(failCancel.value.cancelled, true);
  const failRestart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: failKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(failRestart.ok, true, JSON.stringify(failRestart));
  assert.equal(freshSessions.length, failSessionsBeforeVerdict + 2, 'a new pull after cancel opens a worker session');
  await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });

  // Bullet 4: a verify-less ticket keeps today's behavior exactly - the next task
  // opens a normal worker session, never a verifier, and the pull completes.
  const lessMarkdown = [
    'Ticket 1: Verify less flow','Type: Feature','Priority: Medium',
    'Tasks:','- [ ] Less first task','- [ ] Less second task','',
  ].join('\n');
  const lessImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: lessMarkdown, project: 'VNL', projectName: 'Verify Less Board', sprintName: 'VL sprint' } });
  assert.equal(lessImport.ok, true, JSON.stringify(lessImport));
  const lessKey = lessImport.value.tickets[0].ticketKey;
  assert.equal(lessKey, 'VNL-1');
  // The DoR gate lands a verify-less, contract-less import in backlog; a
  // ticketKey pull still works on a backlog ticket.
  let lessBoard = await call('GET', '/vibeboard/api/board?project=VNL');
  assert.equal(lessBoard.value.tickets.find((row) => row.ticketKey === lessKey).status, 'backlog');
  const lessStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: lessKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(lessStart.ok, true, JSON.stringify(lessStart));
  const lessBeforeClose = freshSessions.length;
  const lessCloseT1 = await tool('vibeboard_update').execute({ ticketKey: lessKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(lessCloseT1.updated, true);
  // No verifier: the next session is a normal worker for T2, exactly one new one.
  assert.equal(freshSessions.length, lessBeforeClose + 1, 'verify-less closing T1 opens exactly one worker session');
  const lessT2 = freshSessions.at(-1);
  assert.ok(lessT2.title.startsWith('Pull ' + lessKey + '.T2'));
  assert.ok(lessT2.prompts[0].content[0].text.includes('Work only on ' + lessKey + '.T2'));
  assert.ok(!lessT2.title.startsWith('Verify '), 'verify-less tickets never open a verifier session');
  lessBoard = await call('GET', '/vibeboard/api/board?project=VNL');
  assert.equal(lessBoard.value.pulls[0].status, 'active');
  assert.equal(lessBoard.value.pulls[0].currentTask, lessKey + '.T2');
  assert.equal(lessBoard.value.pulls[0].verifyingTaskRef, null);
  // Closing T2 completes the pull with no verifier session anywhere.
  const lessCloseT2 = await tool('vibeboard_update').execute({ ticketKey: lessKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(lessCloseT2.updated, true);
  lessBoard = await call('GET', '/vibeboard/api/board?project=VNL');
  assert.equal(lessBoard.value.pulls.length, 0, 'verify-less pull completes without a verifier');
  const lessSessions = freshSessions.slice(lessBeforeClose);
  assert.ok(!lessSessions.some((row) => String(row.title ?? '').startsWith('Verify ')), 'no verifier title anywhere in the verify-less flow');

  // Bullet 5: cancelling while a verifier session owns a closed task ends the
  // pull, and closing a remaining task afterwards schedules no new session.
  const cancelMarkdown = [
    'Ticket 1: Verify cancel flow','Type: Feature','Priority: Medium',
    'Contracts: host-level verifier contract',
    'Tasks:','- [ ] Cancel first task','  Verify: node tools/check-cancel-t1.mjs',
    '- [ ] Cancel second task','  Verify: node tools/check-cancel-t2.mjs',
    'Verify: node tools/check-cancel.mjs','',
  ].join('\n');
  const cancelImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: cancelMarkdown, project: 'VFC', projectName: 'Verify Cancel Board', sprintName: 'VC sprint' } });
  assert.equal(cancelImport.ok, true, JSON.stringify(cancelImport));
  const cancelKey = cancelImport.value.tickets[0].ticketKey;
  assert.equal(cancelKey, 'VFC-1');
  const cancelStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: cancelKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(cancelStart.ok, true, JSON.stringify(cancelStart));
  const cancelBeforeClose = freshSessions.length;
  const cancelCloseT1 = await tool('vibeboard_update').execute({ ticketKey: cancelKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(cancelCloseT1.updated, true);
  assert.equal(freshSessions.length, cancelBeforeClose + 1, 'closing T1 opens the verifier session');
  assert.equal(freshSessions.at(-1).title, 'Verify ' + cancelKey + '.T1');
  // The pull is waiting on the open verifier; cancel ends it.
  const cancelResult = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'cancel' } });
  assert.equal(cancelResult.ok, true, JSON.stringify(cancelResult));
  assert.equal(cancelResult.value.cancelled, true);
  let cancelBoard = await call('GET', '/vibeboard/api/board?project=VFC');
  assert.equal(cancelBoard.value.pulls.length, 0, 'cancelled pull leaves no active or paused pull');
  // Closing the remaining open task after cancel schedules no new session.
  const cancelSessionsAfter = freshSessions.length;
  const cancelCloseT2 = await tool('vibeboard_update').execute({ ticketKey: cancelKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(cancelCloseT2.updated, true);
  assert.equal(freshSessions.length, cancelSessionsAfter, 'a cancelled pull schedules no session for a later close');

  // Regression: a multi-task ticket with only a cumulative ticket Verify must
  // not run that final gate against T1. T1 advances normally; the ticket Verify
  // runs once, after the last task closes.
  const finalOnlyMarkdown = [
    'Ticket 1: Final-only verify flow','Type: Feature','Priority: Medium',
    'Contracts: cumulative final-gate contract',
    'Tasks:','- [ ] First final-only task','- [ ] Second final-only task',
    'Verify: node tools/check-final-only.mjs','',
  ].join('\n');
  const finalOnlyImport = await call('POST', '/vibeboard/api/op', { op: 'import', payload: { markdown: finalOnlyMarkdown, project: 'VFT', projectName: 'Verify Final Board', sprintName: 'VT sprint' } });
  assert.equal(finalOnlyImport.ok, true, JSON.stringify(finalOnlyImport));
  const finalOnlyKey = finalOnlyImport.value.tickets[0].ticketKey;
  assert.equal(finalOnlyKey, 'VFT-1');
  const finalOnlyStart = await call('POST', '/vibeboard/api/op', { op: 'pull', payload: { action: 'start', ticketKey: finalOnlyKey, workspaceId: 'ws-default', provider: 'deepseek-account', model: 'deepseek-flash' } });
  assert.equal(finalOnlyStart.ok, true, JSON.stringify(finalOnlyStart));
  const finalOnlyClaim = await tool('vibeboard_update').execute({ ticketKey: finalOnlyKey, claim: true, claimedBy: 'DSH' }, {});
  assert.equal(finalOnlyClaim.updated, true);
  const finalOnlyBeforeT1 = freshSessions.length;
  const finalOnlyCloseT1 = await tool('vibeboard_update').execute({ ticketKey: finalOnlyKey, taskKey: 'T1', isDone: true, handoffDelta: delta }, {});
  assert.equal(finalOnlyCloseT1.updated, true);
  assert.equal(freshSessions.length, finalOnlyBeforeT1 + 1, 'T1 must advance directly to the T2 worker, not a verifier');
  assert.ok(freshSessions.at(-1).title.startsWith('Pull ' + finalOnlyKey + '.T2'));
  let finalOnlyBoard = await call('GET', '/vibeboard/api/board?project=VFT');
  assert.equal(finalOnlyBoard.value.pulls[0].currentTask, finalOnlyKey + '.T2');
  assert.equal(finalOnlyBoard.value.pulls[0].verifyingTaskRef, null);
  const finalOnlyBeforeT2 = freshSessions.length;
  const finalOnlyCloseT2 = await tool('vibeboard_update').execute({ ticketKey: finalOnlyKey, taskKey: 'T2', isDone: true, handoffDelta: delta }, {});
  assert.equal(finalOnlyCloseT2.updated, true);
  assert.equal(freshSessions.length, finalOnlyBeforeT2 + 1, 'the last task opens one final-gate verifier');
  const finalOnlyVerifier = freshSessions.at(-1);
  assert.equal(finalOnlyVerifier.title, 'Verify ' + finalOnlyKey + '.T2');
  const finalOnlyPrompt = finalOnlyVerifier.prompts[0].content[0].text;
  assert.ok(finalOnlyPrompt.includes('node tools/check-final-only.mjs'), 'the final verifier runs the ticket Verify');
  assert.ok(finalOnlyPrompt.includes('Task Verify commands (this task):\n  (none)'));
  assert.ok(finalOnlyPrompt.includes('Ticket Verify commands (final integrated gate):\n  node tools/check-final-only.mjs'));
  assert.ok(!finalOnlyPrompt.includes('(deferred until the final task; do not run)'));
  const finalOnlyVerdict = await tool('vibeboard_verify').execute({ ticketKey: finalOnlyKey, taskKey: 'T2', verdict: 'pass', evidence: 'final-only regression: final gate passed', actor: 'verifier-agent' }, {});
  assert.equal(finalOnlyVerdict.updated, true);
  finalOnlyBoard = await call('GET', '/vibeboard/api/board?project=VFT');
  assert.equal(finalOnlyBoard.value.pulls.length, 0, 'the final-only ticket completes after the final gate passes');

  assert.ok(warnings.length >= 0);
  console.log('HOST OK', 'sessions=' + freshSessions.length);
} finally {
  host.dispose();
  await fs.rm(tmp, { recursive: true, force: true });
}
