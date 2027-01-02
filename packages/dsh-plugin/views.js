/**
 * Local board store for the ticket board plugin.
 *
 * Everything lives in one JSON document on this machine: projects, sprints,
 * tickets, their tasks, dependency edges, and a bounded activity log. The store
 * owns the file, the mutation queue, and every derived value the tools and the
 * board page read, so the Host, the tools, and the browser cannot disagree
 * about what a blocker or a ticket status means.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export const STATUSES = ['backlog', 'ready', 'in_progress', 'in_review', 'done']
export const STATUS_LABELS = {
  backlog: 'Backlog',
  ready: 'Ready',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
}
export const SPRINT_STATUSES = ['planned', 'active', 'completed', 'archived']
export const DEFAULT_PROJECT_KEY = 'VB'
const LOG_LIMIT = 400
const STATE_VERSION = 1

/** The board directory, preferring DSH_HOME so a profile keeps its own board. */
export function resolveDataDir(explicit, env) {
  const source = env === undefined ? process.env : env
  const chosen = typeof explicit === 'string' ? explicit.trim() : ''
  if (chosen !== '') return path.resolve(chosen)
  const home = typeof source.DSH_HOME === 'string' ? source.DSH_HOME.trim() : ''
  const base = home !== '' ? home : path.join(homedir(), '.dsh')
  return path.join(base, 'vibeboard')
}

export function emptyState() {
  return { version: STATE_VERSION, projects: [], sprints: [], tickets: [], pulls: [], logs: [] }
}

function text(value, limit) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return limit === undefined ? trimmed : trimmed.slice(0, limit)
}

function slugKey(value, fallback) {
  const raw = text(value, 24).toUpperCase().replace(/[^A-Z0-9]+/g, '')
  return raw === '' ? fallback : raw.slice(0, 8)
}

export function normalizeState(raw) {
  const state = emptyState()
  if (raw === null || typeof raw !== 'object') return state
  if (Array.isArray(raw.projects)) state.projects = raw.projects.filter((row) => row && typeof row === 'object')
  if (Array.isArray(raw.sprints)) state.sprints = raw.sprints.filter((row) => row && typeof row === 'object')
  if (Array.isArray(raw.tickets)) state.tickets = raw.tickets.filter((row) => row && typeof row === 'object')
  if (Array.isArray(raw.pulls)) state.pulls = raw.pulls.filter((row) => row && typeof row === 'object')
  if (Array.isArray(raw.logs)) state.logs = raw.logs.filter((row) => row && typeof row === 'object').slice(-LOG_LIMIT)
  for (const sprint of state.sprints) {
    if (!SPRINT_STATUSES.includes(sprint.status)) sprint.status = 'planned'
  }
  for (const run of state.pulls) {
    if (run.scope !== 'ticket' && run.scope !== 'sprint') run.scope = 'ticket'
    if (!['active', 'completed', 'cancelled'].includes(run.status)) run.status = 'completed'
    if (typeof run.currentTask !== 'string') run.currentTask = null
    if (typeof run.sessionId !== 'string') run.sessionId = null
    if (run.workspace === null || typeof run.workspace !== 'object') run.workspace = null
    if (run.model === null || typeof run.model !== 'object') run.model = null
  }
  for (const ticket of state.tickets) {
    if (!STATUSES.includes(ticket.status)) ticket.status = 'backlog'
    if (!Array.isArray(ticket.blockedBy)) ticket.blockedBy = []
    if (!Array.isArray(ticket.tasks)) ticket.tasks = []
    ticket.tasks.sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
  }
  return state
}

/** One board file, one mutation queue, one derived read model. */
export function createBoardStore(options) {
  const settings = options ?? {}
  const dataDir = resolveDataDir(settings.dataDir, settings.env)
  const file = path.join(dataDir, 'board.json')
  let state = emptyState()
  let ready = null
  let queue = Promise.resolve()
  let loadedAt = 0
  /** Modification stamp of the file this in-memory state came from. */
  let stamp = null

  async function readStamp() {
    try {
      const info = await stat(file)
      return info.mtimeMs
    } catch {
      return null
    }
  }

  async function load(options) {
    const settings = options ?? {}
    await mkdir(dataDir, { recursive: true })
    const nextStamp = await readStamp()
    let raw = null
    let readable = true
    try {
      raw = JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      readable = error !== null && error !== undefined && error.code === 'ENOENT'
      if (!readable) settings.log?.('board file could not be read: ' + String(error.message ?? error))
      raw = null
    }
    // A file that exists but cannot be parsed is treated as a write in flight:
    // keep what is in memory instead of replacing it with an empty board.
    if (!readable && nextStamp !== null && loadedAt !== 0) {
      stamp = nextStamp
      return state
    }
    state = normalizeState(raw)
    stamp = nextStamp
    loadedAt = Date.now()
    return state
  }

  async function persist() {
    await mkdir(dataDir, { recursive: true })
    const body = JSON.stringify(state, null, 2) + '\n'
    const temp = file + '.' + process.pid + '.tmp'
    await writeFile(temp, body, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, file)
    stamp = await readStamp()
    loadedAt = Date.now()
  }

  async function ensure() {
    if (ready === null) {
      ready = load()
      await ready
      return state
    }
    await ready
    // Follow an external edit or removal on the next call instead of keeping a
    // stale board for the life of the process.
    if ((await readStamp()) !== stamp) await load()
    return state
  }

  return {
    dataDir,
    file,
    loadedAt: () => loadedAt,
    ensure,
    /** Read the board without holding a write lock. */
    async read(select) {
      await ensure()
      return select === undefined ? state : select(state)
    },
    /** Run one mutation, persist it, and hand back the callback's result. */
    async mutate(change) {
      const run = queue.then(async () => {
        await ensure()
        const result = await change(state)
        await persist()
        return result
      })
      queue = run.then(() => undefined, () => undefined)
      return run
    },
    /** Force a re-read from disk, for an external editor or a sync tool. */
    async reload() {
      const run = queue.then(() => load())
      queue = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

/* ---------------------------------------------------------------- lookups */

export function findProject(state, reference) {
  const wanted = text(reference, 64).toLowerCase()
  if (wanted === '') return undefined
  return state.projects.find((project) => {
    return (
      text(project.id).toLowerCase() === wanted ||
      text(project.key).toLowerCase() === wanted ||
      text(project.name).toLowerCase() === wanted
    )
  })
}

export function projectOf(state, reference) {
  const found = findProject(state, reference)
  if (found !== undefined) return found
  return state.projects.length === 1 ? state.projects[0] : undefined
}

export function ensureProject(state, options) {
  const settings = options ?? {}
  const found = projectOf(state, settings.projectKey ?? settings.projectName ?? settings.projectId)
  if (found !== undefined) return found
  const key = slugKey(settings.projectKey ?? settings.projectName, DEFAULT_PROJECT_KEY)
  const clash = state.projects.some((project) => text(project.key).toUpperCase() === key)
  const project = {
    id: randomUUID(),
    key: clash ? key + String(state.projects.length + 1) : key,
    name: text(settings.projectName ?? settings.projectKey, 80) || 'Local board',
    repoPath: text(settings.repoPath, 400),
    createdAt: new Date().toISOString(),
  }
  state.projects.push(project)
  return project
}

export function nextTicketKey(state, project) {
  let highest = 0
  for (const ticket of state.tickets) {
    if (ticket.projectId !== project.id) continue
    const suffix = text(ticket.ticketKey).split('-').pop()
    const value = Number.parseInt(suffix ?? '', 10)
    if (Number.isFinite(value) && value > highest) highest = value
  }
  return project.key + '-' + String(highest + 1)
}

export function findTicket(state, ticketKey) {
  const wanted = text(ticketKey, 64).toLowerCase()
  if (wanted === '') return undefined
  return state.tickets.find((ticket) => text(ticket.ticketKey).toLowerCase() === wanted)
}

export function findSprint(state, sprintId) {
  return state.sprints.find((sprint) => sprint.id === sprintId || text(sprint.name).toLowerCase() === text(sprintId, 80).toLowerCase())
}

/** Resolve a blocker reference against the board: a ticket, or a task of a ticket. */
export function resolveRef(state, ownerTicket, reference) {
  const raw = text(reference, 96)
  if (raw === '') return null
  const direct = findTicket(state, raw)
  if (direct !== undefined) return { kind: 'ticket', ticket: direct }
  const dot = raw.indexOf('.')
  if (dot > 0) {
    const ticket = findTicket(state, raw.slice(0, dot))
    const taskKey = text(raw.slice(dot + 1), 32)
    if (ticket !== undefined && taskKey !== '') {
      const task = ticket.tasks.find((row) => text(row.taskKey).toLowerCase() === taskKey.toLowerCase())
      return task === undefined ? null : { kind: 'task', ticket, task }
    }
  }
  const own = ownerTicket?.tasks?.find((row) => text(row.taskKey).toLowerCase() === raw.toLowerCase())
  return own === undefined ? null : { kind: 'task', ticket: ownerTicket, task: own }
}

export function refResolved(node) {
  if (node === null) return true
  if (node.kind === 'ticket') return node.ticket.status === 'done'
  return node.task.isDone === true || node.ticket.status === 'done'
}

function refLabel(node) {
  if (node === null) return '?'
  if (node.kind === 'ticket') return node.ticket.ticketKey
  return node.ticket.ticketKey + '.' + node.task.taskKey
}

/* ------------------------------------------------------------ derivations */

/** The single resolution rule the tools and the page share. */
export function resolveTicket(state, ticket) {
  if (ticket.status === 'done') {
    return {
      isBlocked: false,
      canPullToChat: true,
      unresolvedBlockers: [],
      ticketLevelBlockers: [],
      unresolvedTaskBlockers: {},
    }
  }
  const ticketLevelBlockers = ticket.blockedBy.map((ref) => resolveRef(state, ticket, ref)).filter((node) => !refResolved(node))
  const unresolvedTaskBlockers = {}
  let workableIncompleteTask = false
  for (const task of ticket.tasks) {
    const blockers = task.blockedBy.map((ref) => resolveRef(state, ticket, ref)).filter((node) => !refResolved(node))
    const combined = ticketLevelBlockers.concat(blockers)
    if (task.isDone !== true) {
      if (combined.length === 0) workableIncompleteTask = true
      if (combined.length > 0) unresolvedTaskBlockers[task.taskKey] = combined.map(refLabel)
    }
  }
  const anyTaskDone = ticket.tasks.every((task) => task.isDone === true)
  const canPullToChat =
    ticketLevelBlockers.length === 0 &&
    (ticket.tasks.length === 0 || anyTaskDone || workableIncompleteTask)
  return {
    isBlocked: ticketLevelBlockers.length > 0,
    canPullToChat,
    unresolvedBlockers: ticketLevelBlockers.map(refLabel),
    ticketLevelBlockers: ticketLevelBlockers.map(refLabel),
    unresolvedTaskBlockers,
  }
}

export function blockedByMe(state, ticketKey) {
  return state.tickets
    .filter((ticket) => ticket.status !== 'done')
    .filter((ticket) => ticket.blockedBy.some((ref) => text(ref).toLowerCase() === text(ticketKey).toLowerCase()))
    .map((ticket) => ticket.ticketKey)
}

export function isSprintClosed(sprint) {
  return sprint !== undefined && sprint !== null && (sprint.status === 'completed' || sprint.status === 'archived')
}

export function sprintRank(state, ticket) {
  const sprint = state.sprints.find((row) => row.id === ticket.sprintId)
  if (sprint === undefined) return 0
  if (isSprintClosed(sprint)) return 0
  return sprint.orderIndex ?? 0
}

/** A ticket plus everything the board page needs to draw it. */
export function ticketView(state, ticket) {
  const resolution = resolveTicket(state, ticket)
  const sprint = state.sprints.find((row) => row.id === ticket.sprintId)
  const doneCount = ticket.tasks.filter((task) => task.isDone === true).length
  return {
    id: ticket.id,
    ticketKey: ticket.ticketKey,
    title: ticket.title,
    type: ticket.type,
    priority: ticket.priority,
    status: ticket.status,
    // A deleted sprint leaves no dangling id: its tickets read as backlog.
    sprintId: sprint === undefined ? null : ticket.sprintId,
    sprintName: sprint === undefined ? null : sprint.name,
    claimedBy: ticket.claimedBy ?? null,
    position: ticket.position ?? 0,
    files: ticket.files ?? '',
    context: ticket.context ?? '',
    precheck: ticket.precheck ?? '',
    contracts: ticket.contracts ?? '',
    verify: ticket.verify ?? '',
    guard: ticket.guard ?? '',
    blockedBy: ticket.blockedBy.slice(),
    externalBlockers: (ticket.externalBlockers ?? []).slice(),
    resolvedBlockers: ticket.blockedBy
      .map((ref) => resolveRef(state, ticket, ref))
      .filter((node) => node !== null && refResolved(node))
      .map(refLabel),
    unresolvedBlockers: resolution.unresolvedBlockers,
    unresolvedTaskBlockers: resolution.unresolvedTaskBlockers,
    isBlocked: resolution.isBlocked,
    canPullToChat: resolution.canPullToChat,
    blocks: blockedByMe(state, ticket.ticketKey),
    doneCount,
    taskCount: ticket.tasks.length,
    tasks: ticket.tasks.map((task) => ({
      taskKey: task.taskKey,
      title: task.title,
      isDone: task.isDone === true,
      blockedBy: (task.blockedBy ?? []).slice(),
      verify: task.verify ?? '',
      handoffDelta: task.handoffDelta ?? '',
    })),
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  }
}

export function sprintView(state, sprint) {
  const tickets = state.tickets.filter((ticket) => ticket.sprintId === sprint.id)
  const taskCount = tickets.reduce((total, ticket) => total + ticket.tasks.length, 0)
  const doneTaskCount = tickets.reduce((total, ticket) => {
    return total + ticket.tasks.filter((task) => task.isDone === true).length
  }, 0)
  return {
    id: sprint.id,
    projectId: sprint.projectId,
    name: sprint.name,
    goal: sprint.goal ?? '',
    status: sprint.status,
    orderIndex: sprint.orderIndex ?? 0,
    ticketCount: tickets.length,
    doneCount: tickets.filter((ticket) => ticket.status === 'done').length,
    taskCount,
    doneTaskCount,
    createdAt: sprint.createdAt,
    completedAt: sprint.completedAt ?? null,
  }
}

/** The open work of a sprint: task references, as "VB-1.T2" strings, of every
 * task in the sprint that is not done yet. Tickets without tasks contribute
 * nothing, so they never block sprint completion. */
export function openSprintTasks(state, sprint) {
  const open = []
  for (const ticket of state.tickets) {
    if (ticket.sprintId !== sprint.id) continue
    const prefix = ticket.ticketKey + '.'
    for (const task of ticket.tasks) {
      if (task.isDone === true) continue
      const raw = text(task.taskKey)
      // Accept both the legacy short task key ('T2') and the store's full
      // key ('VB-1.T2') so callers always get one normalized reference.
      open.push(raw.toUpperCase().startsWith(prefix.toUpperCase()) ? raw : prefix + raw)
    }
  }
  return open
}

/* --------------------------------------------------------------- pull runs */

export function findPull(state, id) {
  const wanted = text(id, 80).toLowerCase()
  if (wanted === '') return undefined
  return (state.pulls ?? []).find((run) => text(run.id).toLowerCase() === wanted)
}

export function activePull(state) {
  return (state.pulls ?? []).find((run) => run.status === 'active')
}
export function currentPull(state) {
  return (state.pulls ?? []).find((run) => run.status === 'active' || run.status === 'paused')
}

/** The tickets a pull covers, in board order. */
export function pullScopeTickets(state, run) {
  if (run.scope === 'ticket') {
    const ticket = findTicket(state, run.ticketKey)
    return ticket === undefined ? [] : [ticket]
  }
  const sprint = state.sprints.find((row) => row.id === run.sprintId)
  if (sprint === undefined) return []
  return state.tickets
    .filter((ticket) => ticket.sprintId === sprint.id)
    .filter((ticket) => !Array.isArray(run.ticketKeys) || run.ticketKeys.some((key) => String(key).toLowerCase() === ticket.ticketKey.toLowerCase()))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.ticketKey.localeCompare(b.ticketKey))
}

export function pullScopeExists(state, run) {
  if (run.scope === 'ticket') return findTicket(state, run.ticketKey) !== undefined
  return state.sprints.some((row) => row.id === run.sprintId)
}

export function pullRef(ticket, task) {
  return ticket.ticketKey + '.' + task.taskKey
}

/** The scope's next workable task: first open task in board order with no open blocker. */
export function nextPullTask(state, run) {
  const tickets = pullScopeTickets(state, run)
  const blocked = []
  let open = 0
  let found = null
  for (const ticket of tickets) {
    if (ticket.status === 'done') continue
    const resolution = resolveTicket(state, ticket)
    for (const task of ticket.tasks) {
      if (task.isDone === true) continue
      open += 1
      const blockers = resolution.unresolvedTaskBlockers[task.taskKey]
      if (Array.isArray(blockers) && blockers.length > 0) {
        blocked.push({ ref: ticket.ticketKey + '.' + task.taskKey, blockers: blockers.slice() })
        continue
      }
      if (found === null) found = { ticket, task }
    }
  }
  return {
    ticket: found === null ? null : found.ticket,
    task: found === null ? null : found.task,
    open,
    waiting: found === null && open > 0,
    blocked,
  }
}

/** The prompt a freshly created session receives for one pulled task. */
export function renderPullPrompt(state, run, ticket, task) {
  const sprint = state.sprints.find((row) => row.id === (run.scope === 'sprint' ? run.sprintId : ticket.sprintId))
  const taskRef = pullRef(ticket, task)
  const scope = run.scope === 'ticket'
    ? 'ticket ' + ticket.ticketKey + ' — ' + ticket.title
    : 'sprint ' + (sprint === undefined ? run.sprintId : sprint.name) + (sprint !== undefined && text(sprint.goal) !== '' ? ' — ' + text(sprint.goal) : '')
  const lines = []
  lines.push('VibeBoard pull ' + run.id + ' — work on exactly ONE task in this session.')
  lines.push('')
  lines.push('Scope: ' + scope)
  lines.push('Current task: ' + taskRef + ' — ' + task.title)
  lines.push('')
  lines.push('RULES (must follow):')
  lines.push('1. Work only on ' + taskRef + ' in this session. Do not start any other task.')
  lines.push('2. Before editing, update the ticket on the board: call vibeboard_update with {"ticketKey":"' + ticket.ticketKey + '","claim":true,"claimedBy":"DSH","status":"in_progress"}. The ticket status must show in_progress while you work.')
  lines.push('3. Read the full task spec first: vibeboard_spec with {"ticketKey":"' + ticket.ticketKey + '","taskKey":"' + task.taskKey + '"}.')
  lines.push('4. You are the orchestrator: do not implement the task directly. Delegate implementation and its Verify step to a subagent (call the subagent tool, or tools.subagent inside run_code in PTC mode), omitting provider and model so it runs on the default local executor. Give it the full task spec and the context it needs, then review its reported result. Make sure the task is done exactly as that spec says, including its Task Verify step. The ticket-level Verify is the final integrated gate and is not a requirement for an intermediate task.')
  lines.push('5. When the task is done, close it on the board: vibeboard_update with {"ticketKey":"' + ticket.ticketKey + '","taskKey":"' + task.taskKey + '","isDone":true,"handoffDelta":"Changed: ...\\nContracts: ...\\nVerified: ... (commit <sha>)\\nNext/Caveats: ..."}. Update the ticket status to done only if every task of ' + ticket.ticketKey + ' is now done; the board also marks the ticket done when its last task closes. Never pass status "done" while other tasks on the ticket are still open — it closes them all.')
  lines.push('6. Stop after this one task. Do NOT start another task in this session. The board automatically starts the next open task in a NEW session when this task is closed.')
  lines.push('7. If you cannot finish the task, leave it open, record why with vibeboard_update (note or addTask), and stop. Do not mark it done.')
  const scopeList = []
  for (const scopedTicket of pullScopeTickets(state, run)) {
    if (run.scope === 'sprint') {
      scopeList.push(scopedTicket.ticketKey + ' — ' + scopedTicket.title + ' (' + scopedTicket.status + ')')
    } else {
      scopeList.push('Ticket ' + scopedTicket.ticketKey + ' — ' + scopedTicket.title)
    }
    for (const scopedTask of scopedTicket.tasks) {
      const ref = scopedTicket.ticketKey + '.' + scopedTask.taskKey
      const mark = scopedTask.isDone === true ? 'x' : ref === taskRef ? '>' : ' '
      scopeList.push('  [' + mark + '] ' + ref + ' — ' + scopedTask.title + (ref === taskRef ? '  <-- CURRENT' : ''))
    }
  }
  if (scopeList.length > 0) {
    lines.push('')
    lines.push('Scope plan (one task per fresh session; do not start the others):')
    for (const line of scopeList) lines.push(line)
  }
  return lines.join('\n')
}

/** The prompt a freshly created verifier session receives for one closed task
 * (TICKETBO-4.T1). The verifier never edits code: it runs the task's Verify
 * commands, plus the ticket's final Verify when this is the last task, against
 * the delta's commit SHA and records the verdict itself via vibeboard_verify.
 * Verdict routing (pass advances / fail reopens) is TICKETBO-4.T2; this prompt
 * only produces the verdict. */
export function verificationPlan(ticket, task) {
  const taskVerify = text(task.verify)
  const finalTask = ticket.tasks.every((candidate) => candidate.isDone === true || candidate.taskKey === task.taskKey)
  const ticketVerify = finalTask ? text(ticket.verify) : ''
  return {
    taskVerify,
    ticketVerify,
    finalTask,
    deferredTicketVerify: !finalTask && text(ticket.verify) !== '',
    hasChecks: taskVerify !== '' || ticketVerify !== '',
  }
}

export function renderVerifyPrompt(state, run, ticket, task) {
  const sprint = state.sprints.find((row) => row.id === (run.scope === 'sprint' ? run.sprintId : ticket.sprintId))
  const taskRef = pullRef(ticket, task)
  const scope = run.scope === 'ticket'
    ? 'ticket ' + ticket.ticketKey + ' — ' + ticket.title
    : 'sprint ' + (sprint === undefined ? run.sprintId : sprint.name)
  const delta = text(task.handoffDelta)
  const deltaLines = delta === '' ? ['  (no saved handoff delta)'] : delta.split('\n').map((line) => '  ' + line)
  const plan = verificationPlan(ticket, task)
  const taskVerifyLines = plan.taskVerify === '' ? ['  (none)'] : plan.taskVerify.split('\n').map((line) => '  ' + line)
  const ticketVerifyLines = plan.ticketVerify === '' ? ['  (none)'] : plan.ticketVerify.split('\n').map((line) => '  ' + line)
  const verifiedLine = delta.split('\n').map((line) => line.trim()).find((line) => /^verified:/i.test(line)) ?? ''
  const shaMatch = verifiedLine.match(/\b[0-9a-f]{7,40}\b/i)
  const sha = shaMatch === null ? '' : shaMatch[0]
  const claimant = text(ticket.claimedBy)
  const lines = []
  lines.push('VibeBoard pull ' + run.id + ' — independent verification of exactly ONE closed task in this session.')
  lines.push('')
  lines.push('Scope: ' + scope)
  lines.push('Task under verification: ' + taskRef + ' — ' + task.title)
  lines.push('')
  lines.push('You are a fresh, independent verifier session. Your ONLY job is to verify the closed task below and record its verdict. You must NEVER edit code, never modify any file, and never change the board beyond the single verdict call in step 3.')
  lines.push('')
  lines.push('Saved handoff delta of ' + taskRef + ':')
  for (const line of deltaLines) lines.push(line)
  lines.push('')
  lines.push('Task Verify commands (this task):')
  for (const line of taskVerifyLines) lines.push(line)
  lines.push('')
  lines.push('Ticket Verify commands (final integrated gate):')
  if (plan.finalTask) {
    for (const line of ticketVerifyLines) lines.push(line)
  } else if (plan.deferredTicketVerify) {
    lines.push('  (deferred until the final task; do not run)')
  } else {
    lines.push('  (none)')
  }
  lines.push('')
  lines.push('Do these steps, in order:')
  lines.push('1. Find the delta\'s commit SHA in the Verified line above' + (sha !== '' ? ' (' + sha + ')' : '') + ' and confirm the commit exists in the repository, e.g. git show --stat ' + (sha !== '' ? sha : '<sha>') + '.')
  lines.push('2. Run every verification command listed above for this task against that commit\'s state — for example in a temporary git worktree checked out at that SHA (remove it afterwards), or directly if the current checkout already is that commit. Do not disturb the main working tree, do not commit, and do not change any code to make the commands pass.')
  lines.push('3. Record the verdict: vibeboard_verify with {"ticketKey":"' + ticket.ticketKey + '","taskKey":"' + task.taskKey + '","verdict":"pass","evidence":"the exact commands you ran and their results","actor":"<your independent verifier name>"}. Use "pass" only if every listed command passed against the commit; otherwise use "fail".')
  lines.push('4. The actor must be independent of the worker: it must differ from the ticket claimant' + (claimant !== '' ? ' (' + claimant + ')' : '') + '; the board rejects self-sign-off.')
  lines.push('5. If you cannot complete the verification (missing commit, failing commands, broken environment), record verdict "fail" with evidence describing exactly what blocked you. Never guess and never edit code.')
  lines.push('6. Stop after recording the verdict. The pull acts on the verdict automatically; do not start any other task.')
  return lines.join('\n')
}

/** What the board page and tools read about one pull run. */
export function pullView(state, run) {
  let currentTaskTitle = null
  if (run.currentTask !== null && run.currentTask !== undefined) {
    const raw = String(run.currentTask)
    const dot = raw.indexOf('.')
    if (dot > 0) {
      const ticket = findTicket(state, raw.slice(0, dot))
      const task = ticket === undefined ? undefined : ticket.tasks.find((row) => text(row.taskKey).toLowerCase() === text(raw.slice(dot + 1)).toLowerCase())
      if (task !== undefined) currentTaskTitle = task.title
    }
  }
  const sprint = run.sprintId === null || run.sprintId === undefined ? undefined : state.sprints.find((row) => row.id === run.sprintId)
  return {
    id: run.id,
    scope: run.scope,
    status: run.status,
    ticketKey: run.ticketKey ?? null,
    sprintId: run.sprintId ?? null,
    sprintName: sprint === undefined ? null : sprint.name,
    currentTask: run.currentTask ?? null,
    currentTaskTitle,
    waiting: (run.currentTask === null || run.currentTask === undefined) && run.status === 'active',
    sessionId: run.sessionId ?? null,
    // TICKETBO-4.T1: task ref of the task whose verifier session is open (null otherwise).
    verifyingTaskRef: run.verifyingTaskRef ?? null,
    workspace: run.workspace === null || run.workspace === undefined
      ? null
      : {
          id: typeof run.workspace.id === 'string' ? run.workspace.id : null,
          title: typeof run.workspace.title === 'string' ? run.workspace.title : '',
          path: typeof run.workspace.path === 'string' ? run.workspace.path : '',
        },
    model: run.model === null || run.model === undefined
      ? null
      : {
          provider: typeof run.model.provider === 'string' ? run.model.provider : '',
          model: typeof run.model.model === 'string' ? run.model.model : '',
          ...(typeof run.model.reasoningEffort === 'string' && run.model.reasoningEffort !== ''
            ? { reasoningEffort: run.model.reasoningEffort }
            : {}),
        },
    createdAt: run.createdAt ?? null,
    updatedAt: run.updatedAt ?? null,
    completedAt: run.completedAt ?? null,
    pausedAt: run.pausedAt ?? null,
    error: run.error ?? null,
  }
}

export function boardView(state, options) {
  const settings = options ?? {}
  const projects = state.projects.map((project) => ({
    id: project.id,
    key: project.key,
    name: project.name,
    repoPath: project.repoPath ?? '',
    ticketCount: state.tickets.filter((ticket) => ticket.projectId === project.id).length,
  }))
  const file = path.join(resolveDataDir(settings.dataDir, settings.env), 'board.json')
  const requested = settings.projectKey === undefined ? undefined : projectOf(state, settings.projectKey)
  const project = requested ?? state.projects[0]
  if (project === undefined) {
    return {
      projects,
      projectId: null,
      projectKey: null,
      projectName: null,
      file,
      sprints: [],
      tickets: [],
      pulls: [],
      counts: {},
      updatedAt: new Date().toISOString(),
    }
  }
  const includeCompleted = settings.includeCompleted === true
  const sprints = state.sprints
    .filter((sprint) => sprint.projectId === project.id)
    .filter((sprint) => includeCompleted || !isSprintClosed(sprint))
    .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
    .map((sprint) => sprintView(state, sprint))
  // The sprint list follows the flag. The panel hides tickets of completed
  // sprints while the flag is off; this payload still lists every ticket so
  // the tool API keeps its documented behaviour.
  const tickets = state.tickets
    .filter((ticket) => ticket.projectId === project.id)
    .map((ticket) => ticketView(state, ticket))
    .sort((a, b) => sprintRank(state, a) - sprintRank(state, b) || (a.position ?? 0) - (b.position ?? 0) || a.ticketKey.localeCompare(b.ticketKey))
  const pulls = (state.pulls ?? [])
    .filter((run) => run.projectId === project.id && (run.status === 'active' || run.status === 'paused'))
    .map((run) => pullView(state, run))
  const counts = {}
  for (const status of STATUSES) counts[status] = 0
  for (const ticket of tickets) counts[ticket.status] = (counts[ticket.status] ?? 0) + 1
  return {
    projects,
    projectId: project.id,
    projectKey: project.key,
    projectName: project.name,
    file,
    sprints,
    tickets,
    pulls,
    counts,
    updatedAt: new Date().toISOString(),
  }
}

/* --------------------------------------------------------------- activity */

export function pushLog(state, entry) {
  state.logs.push({
    id: randomUUID(),
    at: new Date().toISOString(),
    kind: text(entry.kind, 24) || 'note',
    ticketKey: text(entry.ticketKey, 32),
    text: text(entry.text, 400),
  })
  if (state.logs.length > LOG_LIMIT) state.logs = state.logs.slice(-LOG_LIMIT)
}

/* ------------------------------------------------------------ hydrated spec */

function invariantLine(label, value) {
  const body = text(value, 800)
  return body === '' ? null : '- ' + label + ': ' + body
}

/** The exact text a coding session should start from. */
export function hydrateSpec(state, options) {
  const settings = options ?? {}
  const ticket = findTicket(state, settings.ticketKey)
  if (ticket === undefined) return null
  const resolution = resolveTicket(state, ticket)
  const sprint = state.sprints.find((row) => row.id === ticket.sprintId)
  const lines = []
  lines.push('VibeBoard Ref: ' + ticket.ticketKey + (settings.taskKey ? ' / ' + settings.taskKey : ''))
  if (resolution.isBlocked) {
    lines.push('[WARNING: BLOCKED BY ' + resolution.unresolvedBlockers.join(', ') + ' - do not start until upstream blockers complete.]')
  }
  if (sprint !== undefined) {
    lines.push('Sprint: ' + sprint.name + (text(sprint.goal) === '' ? '' : ' - ' + text(sprint.goal, 400)))
  }
  lines.push('Ticket: ' + ticket.ticketKey + ' - ' + ticket.title)
  const chosen = settings.taskKey === undefined
    ? undefined
    : ticket.tasks.find((task) => text(task.taskKey).toLowerCase() === text(settings.taskKey, 32).toLowerCase())
  if (chosen !== undefined) {
    lines.push('Task: ' + chosen.taskKey + ' - ' + chosen.title + (chosen.isDone ? ' (done)' : ''))
    if (text(chosen.verify) !== '') lines.push('Task Verify: ' + text(chosen.verify, 2000))
    const blocked = resolution.unresolvedTaskBlockers[chosen.taskKey]
    if (Array.isArray(blocked) && blocked.length > 0) {
      lines.push('[WARNING: task blocked by ' + blocked.join(', ') + '.]')
    }
  } else if (ticket.tasks.length > 0) {
    lines.push('Tasks:')
    for (const task of ticket.tasks) lines.push('- [' + (task.isDone ? 'x' : ' ') + '] ' + task.taskKey + ' - ' + task.title)
  }
  const ticketVerifyLabel = chosen !== undefined ? 'Ticket Verify (final gate)' : 'Verify'
  const invariants = [
    invariantLine('Files', ticket.files),
    invariantLine('Context', ticket.context),
    invariantLine('Precheck', ticket.precheck),
    invariantLine('Contracts', ticket.contracts),
    invariantLine(ticketVerifyLabel, ticket.verify),
    invariantLine('Guard', ticket.guard),
  ].filter((line) => line !== null)
  if (invariants.length > 0) {
    lines.push('Parent Invariants:')
    for (const line of invariants) lines.push(line)
  }
  const resolved = ticket.blockedBy
    .map((ref) => resolveRef(state, ticket, ref))
    .filter((node) => node !== null && refResolved(node))
    .map(refLabel)
  lines.push(resolved.length === 0 ? 'Resolved Blockers: None' : 'Resolved Blockers: ' + resolved.join(', '))
  const upstream = []
  for (const ref of ticket.blockedBy) {
    const node = resolveRef(state, ticket, ref)
    if (node === null || node.kind !== 'ticket') continue
    for (const task of node.ticket.tasks) {
      const delta = text(task.handoffDelta, 2000)
      if (task.isDone === true && delta !== '') {
        upstream.push('- ' + node.ticket.ticketKey + '.' + task.taskKey + ' - ' + task.title + ': ' + delta)
      }
    }
  }
  if (upstream.length > 0) {
    lines.push('Upstream Handoff Deltas:')
    for (const line of upstream) lines.push(line)
  }
  const external = (ticket.externalBlockers ?? []).map((ref) => text(ref, 80)).filter((ref) => ref !== '')
  if (external.length > 0) lines.push('External Blockers (warning only): ' + external.join(', '))
  return { ticket, text: lines.join('\n'), resolution }
}

export function shortTicket(state, ticket) {
  const view = ticketView(state, ticket)
  return {
    ticketKey: view.ticketKey,
    title: view.title,
    status: view.status,
    sprint: view.sprintName,
    isBlocked: view.isBlocked,
    blockedBy: view.blockedBy,
    canPullToChat: view.canPullToChat,
    tasks: view.tasks.map((task) => task.taskKey + (task.isDone ? ' done' : ' open')),
  }
}

export function statusList() {
  return STATUSES.slice()
}
