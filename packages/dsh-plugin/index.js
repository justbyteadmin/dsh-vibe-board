import { randomUUID } from 'node:crypto';
import { BoardError, TicketboardEngine, defaultLegacyBoardPath, defaultRuntimeDir, defaultVaultPath, mapError } from './engine.js';
import { migrateLegacyBoard, previewMigration } from './migration.js';
import { STATUSES, findSprint, findTicket, nextPullTask, pullRef, pullScopeExists, pullView, renderPullPrompt, renderVerifyPrompt } from './views.js';

export const name = 'vibeboard';
export const inject = ['tools'];

const ROUTE_PATH = '/vibeboard/api';
const BODY_LIMIT = 2 * 1024 * 1024;
const CLAIM_ACTOR = 'agent';
const POLL_MS = 1500;
const MAX_TASK_ATTEMPTS = 3;
const STALL_MS = 2 * 60 * 60 * 1000;
const RUN_BUDGET_MS = 12 * 60 * 60 * 1000;
const WATCHDOG_TICKS = 20;

function required(value, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new BoardError('INVALID_INPUT', field + ' is required');
  return text;
}

function nowIso() {
  return new Date().toISOString();
}

function jsonResult() {
  return {
    output: {
      schema: { type: 'object' },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    },
  };
}

function pick(...values) {
  for (const value of values) if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return '';
}

/**
 * DSHVIBEB-2.T3: portable key for Pull workspace path matching. Backslashes
 * become forward slashes, trailing slashes are stripped, and the result is
 * lowercased only on win32, where Windows path comparison is case-insensitive.
 */
export function pathKey(value, platform = process.platform) {
  const normalized = String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function apply(ctx, config) {
  const settings = config !== null && typeof config === 'object' ? config : {};
  const env = process.env;
  const log = (message) => {
    try { ctx.logger?.warn?.('vibeboard: ' + message); } catch { /* logging must never break a tool */ }
  };
  const vaultPath = pick(settings.vaultPath, defaultVaultPath(env));
  const runtimeDir = pick(settings.runtimeDir, env.VIBEBOARD_RUNTIME_DIR, defaultRuntimeDir(env));
  const legacyBoardPath = pick(settings.legacyBoardPath, env.VIBEBOARD_LEGACY_BOARD, defaultLegacyBoardPath(env));
  const engine = new TicketboardEngine({ vaultPath, runtimeDir, legacyBoardPath, log });
  let pullHost = null;
  let disposed = false;
  let hostMutationDepth = 0;
  let pullQueue = Promise.resolve();

  async function withHostMutation(work) {
    hostMutationDepth += 1;
    try { return await work(); }
    finally { hostMutationDepth -= 1; }
  }

  function serialPull(work) {
    const run = pullQueue.then(work, work);
    pullQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /* --------------------------------------------------------------- pull host */

  const pullUnavailable = () => new BoardError('PULL_UNAVAILABLE', 'the session, model, or workspace service is not available');

  function requirePullHost() {
    if (pullHost === null) throw pullUnavailable();
    return pullHost;
  }

  function errorText(error) {
    return String(error && error.message !== undefined ? error.message : error);
  }

  function agentOptions(exec) {
    const agent = exec === null || exec === undefined ? undefined : exec.agent;
    if (agent === undefined || agent === null) return {};
    const options = {};
    try {
      const roster = typeof agent.ctx?.get === 'function' ? agent.ctx.get('agentPresets') : undefined;
      const composed = roster && typeof roster.composedPreset === 'function' ? roster.composedPreset(agent.ctx) : undefined;
      if (typeof composed === 'string' && composed !== '') options.agentPreset = composed;
    } catch { /* fall back to the host default */ }
    return options;
  }

  function pullTitle(ticket, task) {
    const raw = 'Pull ' + pullRef(ticket, task) + ' — ' + task.title;
    return raw.length > 120 ? raw.slice(0, 119) + '…' : raw;
  }

  /** TICKETBO-4.T1: the verifier session is titled 'Verify <ref>', e.g. 'Verify TICKETBO-4.T1'. */
  function verifyTitle(taskRef) {
    const raw = 'Verify ' + taskRef;
    return raw.length > 120 ? raw.slice(0, 119) + '…' : raw;
  }

  async function pullOptions(projectRef) {
    const host = requirePullHost();
    const catalog = await host.modelController.catalog();
    const workspaces = host.workspaceRegistry.list().map((workspace) => ({
      id: String(workspace.id), title: String(workspace.title), path: String(workspace.path),
    }));
    const models = [];
    for (const group of catalog.groups) {
      for (const model of group.models) {
        models.push({
          provider: group.id, providerName: group.name, id: model.id, name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
        });
      }
    }
    let project = null;
    try { project = await engine._resolveProject(typeof projectRef === 'string' ? projectRef : ''); } catch { project = null; }
    let defaultWorkspaceId = null;
    if (project && project.repoPath) {
      const matched = workspaces.find((workspace) => pathKey(workspace.path) === pathKey(project.repoPath));
      if (matched) defaultWorkspaceId = matched.id;
    }
    return {
      workspaces, models,
      defaultModel: {
        provider: catalog.default.provider,
        model: catalog.default.model,
        ...(catalog.default.reasoningEffort === undefined ? {} : { reasoningEffort: catalog.default.reasoningEffort }),
      },
      defaultWorkspaceId,
      projectKey: project ? project.keyPrefix : null,
    };
  }

  async function resolvePullWorkspace(input, project) {
    const host = requirePullHost();
    const byId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : '';
    const reference = typeof input.workspace === 'string' ? input.workspace.trim() : '';
    const workspaces = host.workspaceRegistry.list();
    let found;
    if (byId !== '') found = workspaces.find((workspace) => String(workspace.id) === byId);
    else if (reference !== '') {
      const wanted = reference.toLowerCase();
      found = workspaces.find((workspace) => String(workspace.id).toLowerCase() === wanted || String(workspace.title).toLowerCase() === wanted || pathKey(workspace.path) === pathKey(reference));
      if (found === undefined) {
        try { found = await host.workspaceRegistry.resolveByPath(reference); } catch { found = undefined; }
      }
    } else if (project && project.repoPath) {
      found = workspaces.find((workspace) => pathKey(workspace.path) === pathKey(project.repoPath));
    }
    if (found === undefined) throw new BoardError('PULL_WORKSPACE', 'choose a registered workspace before pulling' + (project && project.repoPath ? ' (no registered workspace matches ' + project.repoPath + ')' : ''));
    return { id: String(found.id), title: String(found.title), path: String(found.path) };
  }

  async function resolvePullModel(input) {
    const host = requirePullHost();
    let provider = typeof input.provider === 'string' ? input.provider.trim() : '';
    let modelId = typeof input.model === 'string' ? input.model.trim() : '';
    let effort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : '';
    const catalog = await host.modelController.catalog();
    if (provider === '' || modelId === '') {
      provider = String(catalog.default.provider);
      modelId = String(catalog.default.model);
      if (effort === '' && typeof catalog.default.reasoningEffort === 'string') effort = catalog.default.reasoningEffort;
    }
    const group = catalog.groups.find((row) => row.id === provider);
    const model = group === undefined ? undefined : group.models.find((row) => row.id === modelId);
    if (model === undefined) throw new BoardError('PULL_MODEL', 'model ' + provider + '/' + modelId + ' is not available');
    if (effort !== '') {
      const efforts = model.reasoning !== undefined && Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts : [];
      if (!efforts.some((row) => row.id === effort)) throw new BoardError('PULL_MODEL', 'model ' + provider + '/' + modelId + ' does not support reasoning effort ' + effort);
    }
    const selection = { provider, model: modelId, ...(effort === '' ? {} : { reasoningEffort: effort }) };
    try { await host.llm.resolveCallConfig(selection); }
    catch (error) { throw new BoardError('PULL_MODEL', 'model ' + provider + '/' + modelId + ' cannot be used: ' + errorText(error)); }
    return selection;
  }

  async function resolveRunTarget(state, run) {
    const host = requirePullHost();
    let workspace;
    if (run.workspace !== null && run.workspace !== undefined && typeof run.workspace === 'object') {
      workspace = await resolvePullWorkspace({ workspaceId: typeof run.workspace.id === 'string' ? run.workspace.id : '', workspace: typeof run.workspace.path === 'string' ? run.workspace.path : '' });
    } else {
      const project = state.projects.find((row) => row.id === run.projectId);
      workspace = await resolvePullWorkspace({}, project);
      run.workspace = workspace;
    }
    let model;
    if (run.model !== null && run.model !== undefined && typeof run.model.provider === 'string' && typeof run.model.model === 'string') {
      model = await resolvePullModel({ provider: run.model.provider, model: run.model.model, reasoningEffort: typeof run.model.reasoningEffort === 'string' ? run.model.reasoningEffort : '' });
    } else {
      model = await resolvePullModel({});
      run.model = model;
    }
    return { workspace, model };
  }

  /**
   * The shared fresh-session creation path: resolve the run's workspace/model,
   * create the session, select the model, name it, and queue its prompt. Worker
   * and verifier sessions (TICKETBO-4.T1) both go through here so they resolve
   * workspace/model/preset identically.
   */
  async function createFreshSession(state, run, title, promptText, options) {
    const host = requirePullHost();
    const target = await resolveRunTarget(state, run);
    const request = { workspaceId: target.workspace.id };
    if (typeof options?.agentPreset === 'string' && options.agentPreset.trim() !== '') request.agentPreset = options.agentPreset.trim();
    let created;
    try { created = await host.sessionController.create(request); }
    catch (error) { throw new BoardError('PULL_FAILED', 'could not create a fresh session: ' + errorText(error)); }
    if (created === null || typeof created !== 'object' || typeof created.sessionId !== 'string' || created.sessionId === '') throw new BoardError('PULL_FAILED', 'session creation returned no session id');
    try {
      const resolved = await host.sessionController.resolveAgent(created.sessionId);
      if (resolved === null || typeof resolved !== 'object' || resolved.agent === undefined) {
        const detail = resolved !== null && typeof resolved === 'object' && resolved.error !== undefined && resolved.error.message !== undefined ? String(resolved.error.message) : 'unknown error';
        throw new Error(detail);
      }
      resolved.agent.model.select(target.model);
    } catch (error) { throw new BoardError('PULL_FAILED', 'could not select the model for the fresh session: ' + errorText(error)); }
    try { await host.sessionController.rename({ sessionId: created.sessionId, title }); }
    catch (error) { log('could not name pull session ' + created.sessionId + ': ' + errorText(error)); }
    try {
      await host.sessionController.prompt({
        sessionId: created.sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: promptText }],
      }, new AbortController().signal);
    } catch (error) { throw new BoardError('PULL_FAILED', 'could not send the prompt to the fresh session: ' + errorText(error)); }
    return { sessionId: created.sessionId, workspace: target.workspace, model: target.model };
  }

  async function openPullSession(state, run, ticket, task, options) {
    const attemptRef = pullRef(ticket, task);
    const attempts = run.taskAttempts !== null && typeof run.taskAttempts === 'object' ? { ...run.taskAttempts } : {};
    const used = typeof attempts[attemptRef] === 'number' ? attempts[attemptRef] : 0;
    if (used >= MAX_TASK_ATTEMPTS) {
      throw new BoardError('PULL_RETRY_CAP', 'task ' + attemptRef + ' has already been opened ' + String(used) + ' times in this pull; a human resume grants one more attempt, or cancel the pull', { taskRef: attemptRef });
    }
    attempts[attemptRef] = used + 1;
    run.taskAttempts = attempts;
    return createFreshSession(state, run, pullTitle(ticket, task), renderPullPrompt(state, run, ticket, task), options);
  }

  /**
   * TICKETBO-4.T1/T2: open the fresh verifier session for a closed task. The
   * verifier consumes the same per-task retry budget as worker sessions
   * (run.taskAttempts keyed by task ref, MAX_TASK_ATTEMPTS), so repeated
   * verifier session failures pause via PULL_RETRY_CAP and a human resume
   * grants one more attempt through the existing resume logic, which clears
   * run.error.details.taskRef from run.taskAttempts.
   */
  async function openVerifySession(state, run, ticket, task, options) {
    const taskRef = pullRef(ticket, task);
    const attempts = run.taskAttempts !== null && typeof run.taskAttempts === 'object' ? { ...run.taskAttempts } : {};
    const used = typeof attempts[taskRef] === 'number' ? attempts[taskRef] : 0;
    if (used >= MAX_TASK_ATTEMPTS) {
      throw new BoardError('PULL_RETRY_CAP', 'verifier for task ' + taskRef + ' has already been opened ' + String(used) + ' times in this pull; a human resume grants one more attempt, or cancel the pull', { taskRef });
    }
    attempts[taskRef] = used + 1;
    run.taskAttempts = attempts;
    const opened = await createFreshSession(state, run, verifyTitle(taskRef), renderVerifyPrompt(state, run, ticket, task), options);
    log('pull ' + run.id + ': opened verifier session ' + opened.sessionId + ' for ' + taskRef);
    return opened;
  }

  function currentTaskIsOpen(state, run) {
    if (typeof run.currentTask !== 'string' || run.currentTask === '') return false;
    const dot = run.currentTask.indexOf('.');
    if (dot <= 0) return false;
    const ticket = findTicket(state, run.currentTask.slice(0, dot));
    if (ticket === undefined) return false;
    const task = ticket.tasks.find((row) => String(row.taskKey).toLowerCase() === run.currentTask.slice(dot + 1).toLowerCase());
    return task !== undefined && task.isDone !== true;
  }

  /**
   * TICKETBO-4.T3: the verification verdict the Pull currently owes, if any:
   * the current task is a closed task with a saved handoff delta on a verify
   * ticket that carries no verdict yet. This is exactly the state
   * runVerifyGate treats as verifier-owned, so restart recovery and resume
   * agree with the gate on when a verifier session owns the Pull. Returns
   * { ticket, task } when a verdict is owed and null otherwise (verify-less
   * tickets, open tasks, recorded verdicts, vanished tasks); a null result
   * while run.verifyingTaskRef is set means the marker is stale.
   */
  function verificationOwed(state, run) {
    if (typeof run.currentTask !== 'string' || run.currentTask === '') return null;
    const dot = run.currentTask.indexOf('.');
    if (dot <= 0) return null;
    const ticket = findTicket(state, run.currentTask.slice(0, dot));
    if (ticket === undefined) return null;
    const task = ticket.tasks.find((row) => String(row.taskKey).toLowerCase() === run.currentTask.slice(dot + 1).toLowerCase());
    if (task === undefined) return null;
    if (task.isDone !== true) return null;
    const savedDelta = typeof task.handoffDelta === 'string' ? task.handoffDelta.trim() : '';
    const ticketVerify = typeof ticket.verify === 'string' ? ticket.verify.trim() : '';
    if (savedDelta === '' || ticketVerify === '') return null; // verify-less: no verdict owed
    if (task.verifyVerdict === 'pass' || task.verifyVerdict === 'fail') return null;
    return { ticket, task };
  }

  async function pauseActive(error, fallbackCode = 'PULL_FAILED') {
    const runtime = await engine.getRuntime();
    if (runtime.activeRun === null) return null;
    const code = error && typeof error.code === 'string' && error.code !== '' ? error.code : fallbackCode;
    const details = error !== null && typeof error === 'object' && error.details !== undefined && error.details !== null ? error.details : undefined;
    return engine.updateActiveRun({ status: 'paused', pausedAt: nowIso(), updatedAt: nowIso(), error: { code, message: errorText(error), ...(details !== undefined ? { details } : {}) } });
  }

  /**
   * TICKETBO-4.T1/T2 verify gate. When the task the Pull is on has been closed
   * by its worker with a saved delta and the ticket carries Verify steps, a
   * fresh verifier session runs between the close and the next task: the
   * verifier runs the ticket's Verify commands against the delta's commit SHA
   * and records the verdict via vibeboard_verify. TICKETBO-4.T2 routes recorded
   * verdicts: pass steps aside so advanceRun proceeds exactly as before (next
   * unblocked task, completion, or wait-for-blockers); fail reopens the task
   * through vault-store (actor 'verifier', evidence as a comment) and pauses
   * the Pull for a human with PULL_VERIFY_FAILED. Returns null when no
   * verification is owed (verify-less tickets keep the exact pre-sprint
   * behavior), { waiting: true } while a live verifier session owns the
   * current task, or { changed, ... } after opening one or routing a verdict.
   * A dead verifier session surfaces through PULL_SESSION_MISSING instead of
   * looping silently; a human resume re-opens it under the shared retry
   * budget. Restart recovery of verifier sessions (re-attach when live, pause
   * with PULL_SESSION_MISSING when dead) is TICKETBO-4.T3 in
   * recoverActiveRun.
   */
  async function runVerifyGate(state, run, options) {
    if (typeof run.currentTask !== 'string' || run.currentTask === '') return null;
    const dot = run.currentTask.indexOf('.');
    if (dot <= 0) return null;
    const ticket = findTicket(state, run.currentTask.slice(0, dot));
    if (ticket === undefined) return null;
    const task = ticket.tasks.find((row) => String(row.taskKey).toLowerCase() === run.currentTask.slice(dot + 1).toLowerCase());
    if (task === undefined) return null;
    // Only a task the worker already closed owes verification.
    if (task.isDone !== true) return null;
    const savedDelta = typeof task.handoffDelta === 'string' ? task.handoffDelta.trim() : '';
    const ticketVerify = typeof ticket.verify === 'string' ? ticket.verify.trim() : '';
    if (savedDelta === '' || ticketVerify === '') return null; // verify-less: today's behavior
    // TICKETBO-4.T2 verdict routing.
    // pass: the gate steps aside and advanceRun proceeds exactly as before -
    // nextPullTask opens the next unblocked task in board order, or the run
    // completes or waits for blockers. The passed task stays closed, so it is
    // never re-opened for verification again.
    if (task.verifyVerdict === 'pass') return null;
    // fail: reopen the task through vault-store only (actor 'verifier', the
    // evidence appended as a comment; the reopen clears the stale verdict so
    // the redo can be verified in a fresh round), reset that task's retry
    // budget so the redo round starts fresh, and pause the Pull for a human.
    // The verifier session and marker are dropped so a human resume opens a
    // fresh WORKER session for the reopened task, never the old verifier.
    if (task.verifyVerdict === 'fail') {
      const taskRef = pullRef(ticket, task);
      const evidence = typeof task.verifyEvidence === 'string' ? task.verifyEvidence.trim() : '';
      await engine.reopenFailedVerification({ ticketKey: ticket.ticketKey, taskKey: task.taskKey, evidence });
      const attempts = run.taskAttempts !== null && typeof run.taskAttempts === 'object' ? { ...run.taskAttempts } : {};
      delete attempts[taskRef];
      const evidenceText = evidence === '' ? '(no evidence recorded)' : evidence.length > 300 ? evidence.slice(0, 299) + '...' : evidence;
      const message = 'verification of ' + taskRef + ' failed; the task was reopened for rework (evidence appended as a comment by the verifier) and the pull is paused for a human. Evidence: ' + evidenceText;
      const failPatch = {
        sessionId: null, verifyingTaskRef: null, taskAttempts: attempts,
        status: 'paused', pausedAt: nowIso(), updatedAt: nowIso(), lastProgressAt: nowIso(),
        error: { code: 'PULL_VERIFY_FAILED', message, details: { taskRef, verdict: 'fail', evidence } },
      };
      Object.assign(run, failPatch);
      await engine.updateActiveRun(failPatch);
      log('pull ' + run.id + ': verification of ' + taskRef + ' failed; reopened the task and paused for a human');
      return { changed: true, paused: true, status: 'paused', currentTask: run.currentTask, error: message };
    }
    // While a verifier session is open for this task, wait instead of opening another.
    if (run.verifyingTaskRef === run.currentTask && typeof run.sessionId === 'string' && run.sessionId !== '') {
      let live = false;
      try {
        const resolved = await pullHost.sessionController.resolveAgent(run.sessionId);
        live = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined;
      } catch { live = false; }
      if (live) return { changed: false, waiting: true };
      // TICKETBO-4.T2: a dead or missing verifier session surfaces through the
      // existing PULL_SESSION_MISSING pause path instead of silently re-opening
      // every tick. A human resume opens a fresh verifier session (shared retry
      // budget). Restart re-attach of a live verifier and the dead-session pause
      // are handled explicitly by recoverActiveRun (TICKETBO-4.T3).
      throw new BoardError('PULL_SESSION_MISSING', 'the verifier session ' + run.sessionId + ' for ' + run.currentTask + ' is no longer available; the pull was paused instead of looping. Resume opens a fresh verifier session for the task, or cancel.');
    }
    const opened = await openVerifySession(state, run, ticket, task, options);
    const patch = {
      currentTask: run.currentTask, sessionId: opened.sessionId,
      workspace: opened.workspace, model: opened.model,
      verifyingTaskRef: run.currentTask,
      status: 'active', error: null, pausedAt: null,
      lastProgressAt: nowIso(), updatedAt: nowIso(),
    };
    Object.assign(run, patch);
    await engine.setActiveRun(run);
    return { changed: true, currentTask: run.currentTask, sessionId: run.sessionId, verifying: true };
  }

  async function advanceRun(state, run, options) {
    if (!pullScopeExists(state, run)) {
      const finished = await engine.finishActiveRun('cancelled', { cancelledAt: nowIso(), updatedAt: nowIso(), currentTask: null, sessionId: null, verifyingTaskRef: null });
      return { changed: true, status: 'cancelled', run: finished };
    }
    // TICKETBO-4.T1/T2: a closed task with a saved delta on a verify ticket runs
    // the verify gate first - an unverified close opens a verifier session, a
    // recorded pass steps aside to the next task, a fail reopens + pauses.
    const verified = await runVerifyGate(state, run, options);
    if (verified !== null) return verified;
    const next = nextPullTask(state, run);
    if (next.task === null) {
      if (next.open === 0) {
        if (run.status === 'active') {
          const finished = await engine.finishActiveRun('completed', { completedAt: nowIso(), updatedAt: nowIso(), currentTask: null, sessionId: null, error: null, verifyingTaskRef: null });
          return { changed: true, status: 'completed', run: finished };
        }
        return { changed: true, status: run.status };
      }
      if (run.currentTask !== null) {
        const patch = { currentTask: null, sessionId: null, verifyingTaskRef: null, status: 'active', error: null, updatedAt: nowIso() };
        Object.assign(run, patch);
        await engine.updateActiveRun(patch);
        log('pull ' + run.id + ' is waiting for blockers');
      }
      return { changed: false, waiting: true };
    }
    const opened = await openPullSession(state, run, next.ticket, next.task, options);
    const patch = {
      currentTask: pullRef(next.ticket, next.task), sessionId: opened.sessionId,
      workspace: opened.workspace, model: opened.model, status: 'active', error: null, pausedAt: null,
      verifyingTaskRef: null,
      taskAttempts: run.taskAttempts, lastProgressAt: nowIso(),
      updatedAt: nowIso(),
    };
    Object.assign(run, patch);
    await engine.setActiveRun(run);
    return { changed: true, currentTask: run.currentTask, sessionId: run.sessionId };
  }

  async function advanceOnce(options) {
    if (!pullHost) return { skipped: true };
    const runtime = await engine.getRuntime();
    const run = runtime.activeRun;
    if (!run || run.status !== 'active') return { skipped: true };
    const { state } = await engine.loadLegacyState();
    if (currentTaskIsOpen(state, run)) return { waiting: true };
    if (typeof run.currentTask === 'string' && run.currentTask !== '') {
      const dot = run.currentTask.indexOf('.');
      const vanishedTicket = dot > 0 ? findTicket(state, run.currentTask.slice(0, dot)) : undefined;
      const vanishedTask = vanishedTicket === undefined ? undefined : vanishedTicket.tasks.find((row) => String(row.taskKey).toLowerCase() === run.currentTask.slice(dot + 1).toLowerCase());
      if (vanishedTicket === undefined || vanishedTask === undefined) {
        const err = new BoardError('PULL_TASK_MISSING', 'the current task ' + run.currentTask + ' no longer exists on the board (deleted or re-imported); the pull was paused instead of silently advancing past unfinished work. Resume moves on to the next open task; a restored task is picked up again in board order.');
        log('pull ' + run.id + ': ' + err.message);
        const missingPatch = { currentTask: null, sessionId: null, status: 'paused', pausedAt: nowIso(), updatedAt: nowIso(), error: { code: 'PULL_TASK_MISSING', message: err.message } };
        await engine.updateActiveRun(missingPatch);
        return { paused: true, error: err.message };
      }
    }
    try { return await advanceRun(state, run, options); }
    catch (error) {
      log('pull ' + run.id + ' could not advance: ' + errorText(error));
      const paused = await pauseActive(error, 'PULL_FAILED');
      return { paused: true, error: errorText(error), run: paused };
    }
  }

  function advancePulls(options) {
    return serialPull(() => advanceOnce(options));
  }

  /** Why an active/paused Pull can never continue, or null when its scope still exists. */
  function orphanedPullReason(state, run) {
    if (!state.projects.some((row) => row.id === run.projectId)) {
      return { code: 'PROJECT_DELETED', message: 'the project for this pull was deleted; the orphaned pull was cancelled automatically.' };
    }
    if (!pullScopeExists(state, run)) {
      return { code: 'PULL_SCOPE_MISSING', message: 'the sprint or ticket for this pull no longer exists; the orphaned pull was cancelled automatically.' };
    }
    return null;
  }

  /** Retire an active/paused Pull whose project or scope vanished outside the host. */
  async function retireOrphanedPull(state, run) {
    const reason = orphanedPullReason(state, run);
    if (reason === null) return null;
    const finished = await engine.finishActiveRun('cancelled', {
      cancelledAt: nowIso(), updatedAt: nowIso(), currentTask: null, sessionId: null, verifyingTaskRef: null,
      error: reason,
    });
    log('pull ' + run.id + ' was cancelled automatically: ' + reason.message);
    return finished;
  }

  async function startPull(payload, options) {
    const input = payload !== null && typeof payload === 'object' ? payload : {};
    const ticketKey = typeof input.ticketKey === 'string' ? input.ticketKey.trim() : '';
    const sprintRef = typeof input.sprint === 'string' ? input.sprint.trim() : '';
    if ((ticketKey === '') === (sprintRef === '')) throw new BoardError('INVALID_INPUT', 'pass exactly one of ticketKey or sprint');
    requirePullHost();
    return serialPull(async () => {
      const runtime = await engine.getRuntime();
      const { state } = await engine.loadLegacyState();
      if (runtime.activeRun !== null) {
        const retired = await retireOrphanedPull(state, runtime.activeRun);
        if (retired === null) throw new BoardError('PULL_ACTIVE', 'a pull is already active or paused: ' + (runtime.activeRun.currentTask ?? 'starting') + ' — resume or cancel it first');
      }
      let ticket = null; let sprint = null; let project = null;
      if (ticketKey !== '') {
        ticket = findTicket(state, ticketKey);
        if (ticket === undefined) throw new BoardError('NOT_FOUND', 'ticket ' + ticketKey + ' does not exist');
        project = state.projects.find((row) => row.id === ticket.projectId) ?? null;
      } else {
        sprint = findSprint(state, sprintRef);
        if (sprint === undefined) throw new BoardError('NOT_FOUND', 'sprint ' + sprintRef + ' does not exist');
        project = state.projects.find((row) => row.id === sprint.projectId) ?? null;
      }
      if (project === null) throw new BoardError('NOT_FOUND', 'the project of this pull does not exist');
      const workspace = await resolvePullWorkspace(input, project);
      const model = await resolvePullModel(input);
      const run = {
        id: randomUUID(), projectId: project.id, scope: ticket !== null ? 'ticket' : 'sprint',
        ticketKey: ticket !== null ? ticket.ticketKey : null,
        sprintId: sprint !== null ? sprint.id : null,
        currentTask: null, sessionId: null, verifyingTaskRef: null, workspace, model, status: 'active',
        ticketKeys: [], createdAt: nowIso(), updatedAt: nowIso(),
        lastProgressAt: nowIso(), budgetStartedAt: nowIso(), taskAttempts: {},
      };
      const scoped = ticket !== null ? [ticket] : state.tickets.filter((row) => row.sprintId === run.sprintId);
      run.ticketKeys = scoped.slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.ticketKey.localeCompare(b.ticketKey)).map((row) => row.ticketKey);
      const next = nextPullTask(state, run);
      if (next.task === null) {
        if (next.waiting) {
          const parts = next.blocked.slice(0, 4).map((row) => row.ref + ' (blocked by ' + row.blockers.join(', ') + ')');
          const extra = next.blocked.length > 4 ? ' (+' + String(next.blocked.length - 4) + ' more)' : '';
          throw new BoardError('PULL_BLOCKED', 'every open task is blocked: ' + parts.join('; ') + extra);
        }
        if (ticket !== null && ticket.tasks.length === 0) throw new BoardError('PULL_EMPTY', 'ticket ' + ticket.ticketKey + ' has no tasks; add a task before pulling');
        const label = ticket !== null ? 'ticket ' + ticket.ticketKey : 'sprint ' + sprint.name;
        throw new BoardError('PULL_EMPTY', label + ' has no open tasks');
      }
      const opened = await openPullSession(state, run, next.ticket, next.task, options);
      run.currentTask = pullRef(next.ticket, next.task);
      run.sessionId = opened.sessionId;
      await engine.setActiveRun(run);
      return {
        started: true, pull: pullView(state, run),
        task: { ticketKey: next.ticket.ticketKey, taskKey: next.task.taskKey, title: next.task.title },
        session: { id: opened.sessionId, fresh: true, workspace: opened.workspace, model: opened.model },
      };
    });
  }

  async function cancelPull(payload) {
    const input = payload !== null && typeof payload === 'object' ? payload : {};
    const pullId = typeof input.pullId === 'string' ? input.pullId.trim() : '';
    return serialPull(async () => {
      const runtime = await engine.getRuntime();
      const run = runtime.activeRun;
      if (run === null) throw new BoardError('NOT_FOUND', 'no active or paused pull to cancel');
      if (pullId !== '' && run.id !== pullId) throw new BoardError('NOT_FOUND', 'no active pull with that id');
      const { state } = await engine.loadLegacyState();
      const finished = await engine.finishActiveRun('cancelled', { cancelledAt: nowIso(), updatedAt: nowIso(), currentTask: null, sessionId: null, error: null, verifyingTaskRef: null });
      return { cancelled: true, pull: pullView(state, finished) };
    });
  }

  async function stopCurrentSession() {
    return serialPull(async () => {
      const host = requirePullHost();
      const runtime = await engine.getRuntime();
      const run = runtime.activeRun;
      if (run === null || typeof run.sessionId !== 'string' || run.sessionId === '' || typeof run.currentTask !== 'string' || run.currentTask === '') {
        throw new BoardError('NOT_FOUND', 'the active pull has no live session to stop');
      }
      try {
        await host.sessionController.cancel({ sessionId: run.sessionId });
      } catch (error) {
        const code = error && error.code === 'session/not-found' ? 'PULL_SESSION_MISSING' : 'PULL_STOP_FAILED';
        await pauseActive(error, code);
        throw new BoardError(code, 'could not stop the current session: ' + errorText(error));
      }
      const patch = {
        sessionId: null, status: 'paused', pausedAt: nowIso(), updatedAt: nowIso(),
        error: { code: 'PULL_SESSION_STOPPED', message: 'The current session was stopped. Resume opens a fresh session for the open task, or Cancel ends the pull.' },
      };
      await engine.updateActiveRun(patch);
      const { state } = await engine.loadLegacyState();
      return { stopped: true, pull: pullView(state, { ...run, ...patch }) };
    });
  }

  async function resumePull(options) {
    return serialPull(async () => {
      requirePullHost();
      const runtime = await engine.getRuntime();
      let run = runtime.activeRun;
      if (run === null) throw new BoardError('NOT_FOUND', 'there is no paused pull to resume');
      const { state } = await engine.loadLegacyState();
      const retired = await retireOrphanedPull(state, run);
      if (retired !== null) {
        const code = retired.error !== null && typeof retired.error === 'object' && typeof retired.error.code === 'string' ? retired.error.code : 'PULL_SCOPE_MISSING';
        throw new BoardError(code, 'the active pull was cancelled because its project or scope no longer exists; start a new pull');
      }
      try {
        if (run.status === 'active') { const result = await advanceOnce(options); return { resumed: true, ...result }; }
        if (run.error !== null && typeof run.error === 'object' && run.error.code === 'PULL_RETRY_CAP' && run.taskAttempts !== null && typeof run.taskAttempts === 'object') {
          const cappedRef = run.error.details !== null && typeof run.error.details === 'object' && typeof run.error.details.taskRef === 'string' ? run.error.details.taskRef : null;
          if (cappedRef !== null && Object.prototype.hasOwnProperty.call(run.taskAttempts, cappedRef)) {
            run.taskAttempts = { ...run.taskAttempts };
            delete run.taskAttempts[cappedRef];
            await engine.updateActiveRun({ taskAttempts: run.taskAttempts });
          }
        }
        // TICKETBO-4.T2: resume of a Pull that paused while a verifier session
        // owned the current closed task (dead verifier session, verifier retry
        // cap, or stop-session): open a fresh verifier for the task under the
        // shared retry budget. A fail-routed task is already reopened, so it is
        // open and takes the worker path below; a passed task carries a verdict
        // and falls through to the gate, which advances the Pull. TICKETBO-4.T3
        // shares the owed computation with restart recovery (verificationOwed)
        // and drops a stale marker before the worker path runs, so a worker
        // session resumed for a reopened task is never misread as a verifier.
        const markerSet = typeof run.verifyingTaskRef === 'string' && run.verifyingTaskRef === run.currentTask;
        const owed = markerSet ? verificationOwed(state, run) : null;
        if (owed !== null) {
          let vLive = false;
          if (run.sessionId) {
            try { const resolved = await pullHost.sessionController.resolveAgent(run.sessionId); vLive = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined; }
            catch { vLive = false; }
          }
          if (vLive) {
            const livePatch = { status: 'active', error: null, pausedAt: null, updatedAt: nowIso(), lastProgressAt: nowIso(), budgetStartedAt: nowIso() };
            await engine.updateActiveRun(livePatch);
            return { resumed: true, pull: pullView(state, { ...run, ...livePatch }) };
          }
          const opened = await openVerifySession(state, run, owed.ticket, owed.task, options);
          const vPatch = { sessionId: opened.sessionId, workspace: opened.workspace, model: opened.model, status: 'active', error: null, pausedAt: null, taskAttempts: run.taskAttempts, lastProgressAt: nowIso(), budgetStartedAt: nowIso(), updatedAt: nowIso() };
          await engine.updateActiveRun(vPatch);
          return { resumed: true, pull: pullView(state, { ...run, ...vPatch }) };
        }
        if (markerSet) {
          // TICKETBO-4.T3: stale verifier marker (the task was reopened, a
          // verdict was recorded, the delta was cleared, or the task vanished
          // while the Pull was paused): clear it so the worker path below opens
          // a worker session and the worker's later close is not misread as a
          // live verifier session.
          run.verifyingTaskRef = null;
          await engine.updateActiveRun({ verifyingTaskRef: null });
        }
        if (currentTaskIsOpen(state, run)) {
          let live = false;
          if (run.sessionId) {
            try { const resolved = await pullHost.sessionController.resolveAgent(run.sessionId); live = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined; }
            catch { live = false; }
          }
          if (live) {
            const patch = { status: 'active', error: null, pausedAt: null, updatedAt: nowIso(), lastProgressAt: nowIso(), budgetStartedAt: nowIso() };
            await engine.updateActiveRun(patch);
            return { resumed: true, pull: pullView(state, { ...run, ...patch }) };
          }
          const dot = run.currentTask.indexOf('.');
          const ticket = findTicket(state, run.currentTask.slice(0, dot));
          if (ticket === undefined) throw new BoardError('NOT_FOUND', 'the pulled ticket no longer exists');
          const task = ticket.tasks.find((t) => String(t.taskKey).toLowerCase() === run.currentTask.slice(dot + 1).toLowerCase());
          if (task === undefined) throw new BoardError('NOT_FOUND', 'the pulled task no longer exists');
          const opened = await openPullSession(state, run, ticket, task, options);
          const patch = { currentTask: pullRef(ticket, task), sessionId: opened.sessionId, workspace: opened.workspace, model: opened.model, status: 'active', error: null, pausedAt: null, verifyingTaskRef: null, taskAttempts: run.taskAttempts, lastProgressAt: nowIso(), budgetStartedAt: nowIso(), updatedAt: nowIso() };
          await engine.updateActiveRun(patch);
          return { resumed: true, pull: pullView(state, { ...run, ...patch }) };
        }
        const patch = { status: 'active', error: null, pausedAt: null, updatedAt: nowIso(), lastProgressAt: nowIso(), budgetStartedAt: nowIso() };
        await engine.updateActiveRun(patch);
        Object.assign(run, patch);
        const result = await advanceOnce(options);
        return { resumed: true, ...result };
      } catch (error) { await pauseActive(error, 'PULL_FAILED'); throw error; }
    });
  }

  async function recoverActiveRun() {
    return serialPull(async () => {
      if (!pullHost || disposed) return;
      try {
        const runtime = await engine.getRuntime();
        const run = runtime.activeRun;
        if (run === null) return;
        const { state } = await engine.loadLegacyState();
        const retired = await retireOrphanedPull(state, run);
        if (retired !== null) return;
        if (run.status !== 'active') return;
        // TICKETBO-4.T3: a verifying marker only means something while a verdict
        // is owed on the current task. If the task was reopened, a verdict was
        // recorded, or the task vanished while the host was down, the marker is
        // stale: clear it so the worker path or the verify gate handles the run
        // and a later task close is not misread as a live verifier session.
        const owed = verificationOwed(state, run);
        const markerSet = typeof run.verifyingTaskRef === 'string' && run.verifyingTaskRef === run.currentTask;
        if (markerSet && owed === null) {
          run.verifyingTaskRef = null;
          await engine.updateActiveRun({ verifyingTaskRef: null });
        }
        if (currentTaskIsOpen(state, run)) {
          let live = false;
          if (run.sessionId) {
            try { const resolved = await pullHost.sessionController.resolveAgent(run.sessionId); live = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined; }
            catch { live = false; }
          }
          if (!live) {
            const patch = { status: 'paused', pausedAt: nowIso(), updatedAt: nowIso(), error: { code: 'PULL_SESSION_MISSING', message: 'The previous session is no longer available. Resume to start a fresh session for the current task, or cancel.' } };
            await engine.updateActiveRun(patch);
          }
          return;
        }
        // TICKETBO-4.T3: a Pull that owns a verifier session recovers
        // symmetrically with a worker session: a live verifier is re-attached
        // as-is (the run stays active on the same recorded session and no
        // duplicate is opened), and a dead or missing verifier pauses the run
        // with PULL_SESSION_MISSING instead of looping or auto-opening a
        // replacement - a human resume opens a fresh verifier under the shared
        // retry budget. Verdicts recorded while the host was down are not
        // verifier-owed and fall through to advanceOnce, where the gate routes
        // them (pass advances, fail reopens and pauses).
        if (markerSet && owed !== null) {
          let live = false;
          if (typeof run.sessionId === 'string' && run.sessionId !== '') {
            try { const resolved = await pullHost.sessionController.resolveAgent(run.sessionId); live = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined; }
            catch { live = false; }
          }
          if (live) {
            log('pull ' + run.id + ': re-attached to the live verifier session ' + run.sessionId + ' for ' + run.currentTask + ' after restart');
            return;
          }
          const sessionText = typeof run.sessionId === 'string' && run.sessionId !== '' ? 'the verifier session ' + run.sessionId + ' for ' + run.currentTask : 'the verifier session for ' + run.currentTask;
          const err = new BoardError('PULL_SESSION_MISSING', sessionText + ' is no longer available; the pull was paused during recovery instead of opening a replacement session. Resume opens a fresh verifier session for the task, or cancel.');
          log('pull ' + run.id + ': ' + err.message);
          await pauseActive(err, 'PULL_SESSION_MISSING');
          return;
        }
        await advanceOnce(agentOptions());
      } catch (error) {
        log('could not recover active pull: ' + errorText(error));
        try { await pauseActive(error, 'PULL_RECOVERY_FAILED'); } catch { /* best effort */ }
      }
    });
  }

  let watchdogTick = 0;
  async function runWatchdog() {
    if (!pullHost) return;
    const runtime = await engine.getRuntime();
    const run = runtime.activeRun;
    if (run === null || run.status !== 'active') return;
    const { state } = await engine.loadLegacyState();
    const taskOpen = currentTaskIsOpen(state, run);
    // TICKETBO-4.T2: a verifying Pull owns a verifier session for a closed
    // task; the same liveness check applies so a dead verifier surfaces through
    // PULL_SESSION_MISSING even when the board itself sees no changes.
    const verifying = !taskOpen && typeof run.verifyingTaskRef === 'string' && run.verifyingTaskRef === run.currentTask && typeof run.sessionId === 'string' && run.sessionId !== '';
    if ((taskOpen || verifying) && typeof run.sessionId === 'string' && run.sessionId !== '') {
      let live = false;
      try {
        const resolved = await pullHost.sessionController.resolveAgent(run.sessionId);
        live = resolved !== null && typeof resolved === 'object' && resolved.agent !== undefined;
      } catch { live = false; }
      if (!live) {
        const err = new BoardError('PULL_SESSION_MISSING', verifying
          ? 'the verifier session ' + run.sessionId + ' for ' + run.currentTask + ' no longer exists; the run was paused instead of stalling silently. Resume opens a fresh verifier session for the task.'
          : 'the pull session ' + run.sessionId + ' for ' + run.currentTask + ' no longer exists; the run was paused instead of stalling silently. Resume opens a fresh session for the same task.');
        log('watchdog: ' + err.message);
        await pauseActive(err, 'PULL_SESSION_MISSING');
        return;
      }
      if (taskOpen) {
        const lastProgress = typeof run.lastProgressAt === 'string' && run.lastProgressAt !== '' ? run.lastProgressAt : (typeof run.updatedAt === 'string' && run.updatedAt !== '' ? run.updatedAt : run.createdAt);
        const lastMs = Date.parse(String(lastProgress));
        if (!Number.isNaN(lastMs) && Date.now() - lastMs > STALL_MS) {
          const err = new BoardError('PULL_STALLED', 'the pull session for ' + run.currentTask + ' is alive but the board has seen no progress for over ' + String(Math.floor(STALL_MS / 3600000)) + ' hours; the run was paused. Resume opens a fresh session for the task, or cancel.');
          log('watchdog: ' + err.message);
          await pauseActive(err, 'PULL_STALLED');
          return;
        }
      }
    }
    const budgetStart = typeof run.budgetStartedAt === 'string' && run.budgetStartedAt !== '' ? run.budgetStartedAt : run.createdAt;
    const budgetMs = Date.parse(String(budgetStart));
    if (!Number.isNaN(budgetMs) && Date.now() - budgetMs > RUN_BUDGET_MS) {
      const err = new BoardError('PULL_BUDGET_EXCEEDED', 'the pull has been running for over ' + String(Math.floor(RUN_BUDGET_MS / 3600000)) + ' hours; it was paused. Resume starts a fresh budget window (and a fresh session if needed), or cancel.');
      log('watchdog: ' + err.message);
      await pauseActive(err, 'PULL_BUDGET_EXCEEDED');
    }
  }

  let externalTickBusy = false;
  async function externalTick() {
    if (disposed || externalTickBusy || hostMutationDepth > 0) return;
    externalTickBusy = true;
    try {
      const change = await engine.checkExternalChanges();
      if (change.changed) await advancePulls(agentOptions());
      if (++watchdogTick % WATCHDOG_TICKS === 0) await runWatchdog();
    } catch (error) {
      log('vault watcher: ' + errorText(error));
      try { if (pullHost) await pauseActive(error, 'VAULT_INVALID'); } catch { /* best effort */ }
    } finally { externalTickBusy = false; }
  }

  ctx.effect(() => {
    const timer = setInterval(() => { void externalTick(); }, POLL_MS);
    timer.unref?.();
    void externalTick();
    return () => { disposed = true; clearInterval(timer); };
  }, 'vibeboard: obsidian vault watcher');

  ctx.inject(['sessionController', 'modelController', 'workspaceRegistry', 'llm'], (pullCtx) => {
    pullHost = {
      sessionController: pullCtx.sessionController,
      modelController: pullCtx.modelController,
      workspaceRegistry: pullCtx.workspaceRegistry,
      llm: pullCtx.llm,
    };
    pullCtx.effect(() => () => { pullHost = null; }, 'vibeboard: pull services');
    void recoverActiveRun();
  });

  /* ----------------------------------------------------------------- tools */

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_board',
    description: 'Read the local Ticketboard from its Obsidian vault: projects, sprints, and every ticket with status, blockers, task progress, and any active or paused Pull.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project key, slug, or name. Omit for the only project.' },
        includeCompleted: { type: 'boolean', description: 'List completed and archived sprints too. Their tickets are always listed. Defaults to false.' },
      },
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args) => engine.summary({ projectKey: args.project, includeCompleted: args.includeCompleted === true }),
  }), 'vibeboard: board tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_metrics',
    description: 'Read-only factory metrics derived from the Obsidian vault: per project and per ticket type, lead time, first-pass yield, rework rate, human-intervention rate, and pull pause/error counts, live plus a legacy migration archive baseline. Strictly read-only; never writes the vault.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project key, slug, or name. Omit for all projects.' },
      },
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args) => engine.getMetrics({ project: args?.project }),
  }), 'vibeboard: metrics tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_import',
    description: 'Import tickets written in the handoff ticket format into the Obsidian-backed board, creating the project when needed and the sprint that holds them. Re-importing the same title in the sprint updates that ticket in place.',
    parameters: {
      type: 'object',
      properties: {
        markdown: { type: 'string', description: 'The ticket Markdown: one "Ticket N: Title" block per ticket.' },
        project: { type: 'string', description: 'Project key, slug, or name to import into. Omit for the only project.' },
        projectName: { type: 'string', description: 'Display name for a project that does not exist yet.' },
        repoPath: { type: 'string', description: 'Preferred local repository/workspace path for a new project.' },
        sprintName: { type: 'string', description: 'Sprint to create or reuse. Defaults to the document Sprint line, else the next order number.' },
        sprintGoal: { type: 'string', description: 'Sprint goal, shown above the tickets.' },
        targetStatus: { type: 'string', enum: ['backlog', 'ready', 'in_progress'], description: 'Status for created tickets. Defaults to ready.' },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => withHostMutation(async () => {
      const result = await engine.importHandoff(args, 'agent');
      await advancePulls(agentOptions(exec));
      return result;
    }),
  }), 'vibeboard: import tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_spec',
    description: 'Read the hydrated spec for one ticket or task from the Obsidian vault: sprint goal, parent invariants, blockers, and handoff deltas from upstream tickets. Read it before editing code.',
    parameters: {
      type: 'object',
      properties: {
        ticketKey: { type: 'string', description: 'Ticket key, such as VB-3.' },
        taskKey: { type: 'string', description: 'Task key within the ticket, such as T2 (or VB-3.T2). Omit for the whole ticket.' },
      },
      required: ['ticketKey'],
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (args) => (await engine.getSpec(args)).text,
  }), 'vibeboard: spec tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_update',
    description: 'Update one ticket in the Obsidian-backed board: claim or release it, change status or sprint, add a task, or close a task with its four-line handoff delta. Agent-driven task completion requires Changed / Contracts / Verified / Next-Caveats. Closing or opening tasks updates the ticket status and may advance a Pull.',
    parameters: {
      type: 'object',
      properties: {
        ticketKey: { type: 'string', description: 'Ticket key, such as VB-3.' },
        taskKey: { type: 'string', description: 'Task key within the ticket (for example T2 or VB-3.T2). Required with isDone or handoffDelta.' },
        claim: { type: 'boolean', description: 'true claims the ticket, false releases it.' },
        claimedBy: { type: 'string', description: 'Name to record for the claim. Defaults to agent.' },
        status: { type: 'string', enum: STATUSES, description: 'New ticket status. done is accepted only when every task is complete (or the same call closes the last task with a delta).' },
        sprint: { type: 'string', description: 'Sprint name or id to move the ticket into, or an empty string for the backlog.' },
        addTask: { type: 'string', description: 'Title of a task to append.' },
        isDone: { type: 'boolean', description: 'Close or reopen one task.' },
        handoffDelta: { type: 'string', description: 'Four-line delta: Changed, Contracts, Verified, Next/Caveats (or Deviations). Required for agent completion; placeholder content is rejected, and Verified must cite a commit SHA when the project repoPath is a git repository.' },
        note: { type: 'string', description: 'A note to record in the activity log.' },
        forceOverride: { type: 'boolean', description: 'Explicit user-approved override of upstream blocker gates. Requires forceOverrideReason.' },
        forceOverrideReason: { type: 'string', description: 'At least 20 characters naming who approved the override and why. Required with forceOverride.' },
      },
      required: ['ticketKey'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => withHostMutation(async () => {
      const result = await engine.updateTicket(args, { actor: 'agent', enforceDelta: true });
      await advancePulls(agentOptions(exec));
      return result;
    }),
  }), 'vibeboard: update tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_verify',
    description: 'Record a verification verdict on one closed task from an independent verifier: the verifier records a pass/fail verdict with evidence on a closed task that already has a saved handoff delta; the actor must differ from the ticket claimant, so self-sign-off is rejected. The verdict persists on the task and writes a Verify: system log on the ticket.',
    parameters: {
      type: 'object',
      properties: {
        ticketKey: { type: 'string', description: 'Ticket key, such as VB-3.' },
        taskKey: { type: 'string', description: 'Task key within the ticket (for example T2 or VB-3.T2).' },
        verdict: { type: 'string', enum: ['pass', 'fail'], description: 'The verification verdict: pass or fail.' },
        evidence: { type: 'string', description: 'Concrete evidence behind the verdict, e.g. the verification command run and its result. Required non-empty.' },
        actor: { type: 'string', description: 'Name of the independent verifier. Must differ from the ticket claimant.' },
      },
      required: ['ticketKey', 'taskKey', 'verdict', 'evidence', 'actor'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => withHostMutation(async () => {
      const result = await engine.verifyTask(args);
      await advancePulls(agentOptions(exec));
      return result;
    }),
  }), 'vibeboard: verify tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_blocker',
    description: 'Link or unlink a dependency between two tickets in the Obsidian-backed board. A cycle and a cross-project link are refused.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['link', 'unlink'], description: 'link adds the dependency, unlink removes it.' },
        ticketKey: { type: 'string', description: 'The ticket that waits.' },
        blockedByTicketKey: { type: 'string', description: 'The ticket it waits for.' },
        reason: { type: 'string', description: 'Why the ticket is blocked.' },
      },
      required: ['action', 'ticketKey', 'blockedByTicketKey'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => withHostMutation(async () => {
      const result = await engine.editBlocker(args, { actor: 'agent' });
      await advancePulls(agentOptions(exec));
      return result;
    }),
  }), 'vibeboard: blocker tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_sprint',
    description: 'Create, rename, complete, or delete a sprint in the Obsidian-backed board. Complete is refused for an already-closed sprint or while any ticket task in the sprint is still open. Deleting a sprint with tickets requires confirmName equal to the sprint name and removes those tickets and their tasks.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'rename', 'complete', 'delete'], description: 'What to do with the sprint.' },
        sprint: { type: 'string', description: 'Sprint name or id. Required except with create.' },
        name: { type: 'string', description: 'New sprint name for create and rename.' },
        goal: { type: 'string', description: 'Sprint goal for create.' },
        project: { type: 'string', description: 'Project key, slug, or name. Omit for the only project.' },
        projectName: { type: 'string', description: 'Display name for a project that does not exist yet (create).' },
        ticketAction: { type: 'string', enum: ['none', 'move_to_backlog', 'delete_tickets'], description: 'What to do with tickets when deleting a sprint.' },
        confirmName: { type: 'string', description: 'Exact sprint name required when deleting tickets with the sprint.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => withHostMutation(async () => {
      const result = await engine.editSprint(args, { actor: 'agent' });
      await advancePulls(agentOptions(exec));
      return result;
    }),
  }), 'vibeboard: sprint tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_project',
    description: 'Create, rename, or delete a project in the Obsidian-backed Ticketboard. Deleting a project requires confirmName equal to its exact display name and permanently removes the project folder with all of its sprints, tickets, tasks, logs, and attachments; any active or paused Pull for that project is cancelled.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'rename', 'delete'], description: 'What to do with the project.' },
        project: { type: 'string', description: 'Project key, slug, name, or id. Required for rename and delete.' },
        name: { type: 'string', description: 'Project display name for create or rename.' },
        key: { type: 'string', description: 'Project key prefix for create.' },
        description: { type: 'string', description: 'Optional project description for create.' },
        repoPath: { type: 'string', description: 'Optional repository/workspace path for create.' },
        confirmName: { type: 'string', description: 'Exact project display name required when deleting a project.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args) => withHostMutation(async () => {
      const action = args !== null && typeof args === 'object' ? args.action : undefined;
      if (action === 'delete') return engine.deleteProject(args);
      if (action === 'create' || action === 'rename') return engine.createOrRenameProject(args);
      throw new BoardError('INVALID_INPUT', 'action must be create, rename, or delete');
    }),
  }), 'vibeboard: project tool');

  ctx.effect(() => ctx.tools.register({
    name: 'vibeboard_pull',
    description: 'Pull an entire ticket or sprint into DeepSeek Harness. options lists workspaces, models, the project repo match, and the default model. start opens the first unblocked task in a fresh session; each completed task advances to the next fresh session. Only one pull can be active or paused at a time. cancel stops scheduling future sessions without stopping the current one; resume/retry continues a paused pull.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['options', 'start', 'cancel', 'resume', 'retry', 'stop-session'], description: 'options lists workspaces and models; start begins a pull; cancel stops auto-handoff without stopping the current session; stop-session asks DSH to cancel the current session and pauses the pull; resume or retry continues a paused pull.' },
        ticketKey: { type: 'string', description: 'Ticket key to pull, such as VB-3. Pass with action start; exclusive with sprint.' },
        sprint: { type: 'string', description: 'Sprint name or id to pull. Pass with action start; exclusive with ticketKey.' },
        project: { type: 'string', description: 'Project key, slug, or name for action options.' },
        pullId: { type: 'string', description: 'Pull id to cancel. Omit to cancel the active or paused pull.' },
        workspace: { type: 'string', description: 'Workspace id, title, or directory path to run in. If omitted, a workspace matching the project repo_path is used; otherwise ask the user to choose.' },
        provider: { type: 'string', description: 'Model provider id from action options. Defaults to the Host model when omitted.' },
        model: { type: 'string', description: 'Model id from action options. Defaults to the Host model when omitted.' },
        reasoningEffort: { type: 'string', description: 'Optional reasoning effort id supported by the chosen model.' },
      },
      additionalProperties: false,
    },
    ...jsonResult(),
    execute: async (args, exec) => {
      const action = args !== null && typeof args === 'object' ? args.action : undefined;
      if (action === 'options') return withHostMutation(() => pullOptions(args.project));
      if (action === 'cancel') return withHostMutation(() => cancelPull(args));
      if (action === 'resume' || action === 'retry') return withHostMutation(() => resumePull(agentOptions(exec)));
      if (action === 'stop-session') return withHostMutation(() => stopCurrentSession());
      return withHostMutation(() => startPull(args, agentOptions(exec)));
    },
  }), 'vibeboard: pull tool');

  /* ------------------------------------------------------------- web route */

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: ROUTE_PATH, handler: route }), 'vibeboard: board route');

    function sendJson(response, status, payload) {
      const body = JSON.stringify(payload);
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': String(Buffer.byteLength(body)),
      });
      response.end(body);
    }

    function readBody(request) {
      return new Promise((resolve, reject) => {
        const chunks = []; let size = 0;
        request.on('data', (chunk) => {
          size += chunk.length;
          if (size > BODY_LIMIT) { reject(new Error('request body too large')); request.destroy(); return; }
          chunks.push(chunk);
        });
        request.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (text === '') return resolve({});
          try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
        });
        request.on('error', reject);
      });
    }

    async function runOperation(operation, payload) {
      if (operation === 'import') return engine.importHandoff(payload, 'human');
      if (operation === 'ticket') return engine.updateTicket(payload, { actor: 'human', human: true, enforceDelta: true });
      if (operation === 'blocker') return engine.editBlocker(payload, { actor: 'human' });
      if (operation === 'sprint') return engine.editSprint(payload, { actor: 'human' });
      if (operation === 'pull') {
        const action = payload !== null && typeof payload === 'object' ? payload.action : undefined;
        if (action === 'options') return pullOptions(payload.project);
        if (action === 'cancel') return cancelPull(payload);
        if (action === 'resume' || action === 'retry') return resumePull();
        if (action === 'stop-session') return stopCurrentSession();
        return startPull(payload);
      }
      if (operation === 'project') {
        const action = payload !== null && typeof payload === 'object' ? payload.action : undefined;
        if (action === 'delete') return engine.deleteProject(payload);
        return engine.createOrRenameProject(payload);
      }
      if (operation === 'migrate') {
        if (payload === null || typeof payload !== 'object' || payload.confirm !== true) throw new BoardError('VALIDATION_ERROR', 'migration requires confirm: true');
        return migrateLegacyBoard(engine);
      }
      if (operation === 'new-ticket') {
        const title = required(payload && payload.title, 'title');
        const markdown = 'Ticket 1: ' + title.replace(/\r?\n/g, ' ') + '\nType: Feature\nPriority: Medium\nTasks:\n';
        const result = await engine.importHandoff({ project: payload.project, markdown, targetStatus: 'backlog', sprintId: payload.sprint === undefined || payload.sprint === null || payload.sprint === '' ? null : payload.sprint }, 'human');
        const created = result.tickets && result.tickets[0] ? result.tickets[0] : null;
        return { ticket: created ? { ticketKey: created.ticketKey, title: created.title, status: 'backlog' } : null };
      }
      throw new BoardError('INVALID_INPUT', 'unknown operation ' + String(operation));
    }

    async function route(request, response) {
      const url = new URL(request.url ?? '/', 'http://dsh.internal');
      const suffix = url.pathname.slice(ROUTE_PATH.length);
      try {
        if (suffix === '/board') {
          if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { ok: false, error: { code: 'METHOD', message: 'Use GET' } });
          const project = url.searchParams.get('project') ?? undefined;
          const includeCompleted = url.searchParams.get('includeCompleted') === '1';
          const value = await engine.readBoardView({ projectKey: project, includeCompleted });
          return sendJson(response, 200, { ok: true, value });
        }
        if (suffix === '/pull-options') {
          if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { ok: false, error: { code: 'METHOD', message: 'Use GET' } });
          const value = await withHostMutation(() => pullOptions(url.searchParams.get('project') ?? undefined));
          return sendJson(response, 200, { ok: true, value });
        }
        if (suffix === '/migration') {
          if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { ok: false, error: { code: 'METHOD', message: 'Use GET' } });
          const value = await previewMigration(engine);
          return sendJson(response, 200, { ok: true, value });
        }
        if (suffix === '/spec') {
          const ticketKey = url.searchParams.get('ticketKey');
          if (ticketKey === null) return sendJson(response, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'ticketKey is required' } });
          const taskKey = url.searchParams.get('taskKey') ?? undefined;
          const hydrated = await engine.getSpec({ ticketKey, ...(taskKey !== undefined ? { taskKey } : {}) });
          return sendJson(response, 200, { ok: true, value: { text: hydrated.text, isBlocked: hydrated.isBlocked, canPullToChat: hydrated.canPullToChat, unresolvedBlockers: hydrated.unresolvedBlockers } });
        }
        if (suffix === '/op') {
          if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: { code: 'METHOD', message: 'Use POST' } });
          let body;
          try { body = await readBody(request); } catch { return sendJson(response, 400, { ok: false, error: { code: 'BODY', message: 'Expected a JSON body under 2 MiB' } }); }
          const operation = body === null || typeof body !== 'object' ? '' : body.op;
          const payload = body !== null && typeof body === 'object' && typeof body.payload === 'object' ? body.payload : {};
          const value = await withHostMutation(async () => {
            const result = await runOperation(operation, payload);
            if (!['pull', 'migrate', 'project'].includes(operation)) await advancePulls();
            return result;
          });
          return sendJson(response, 200, { ok: true, value });
        }
        return sendJson(response, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown route' } });
      } catch (error) {
        const mapped = mapError(error);
        const message = mapped instanceof Error ? mapped.message : String(mapped);
        log(message);
        return sendJson(response, 400, { ok: false, error: { code: mapped.code || 'ERROR', message, ...(mapped.details ? { details: mapped.details } : {}) } });
      }
    }
  });
}

/** Named for tests and for any in-process consumer. */
export const boardActions = {};
export { STATUSES } from './views.js';
