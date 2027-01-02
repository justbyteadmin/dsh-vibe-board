import type { Ticket, TicketPriority, TicketStatus, TicketTask, TicketType } from './schemas.js';

export interface ParsedHandoffTask {
  taskKey: string;
  title: string;
  isDone: boolean;
  blockedBy: string[];
  verify?: string;
  handoffDelta?: string;
}

export interface ParsedHandoffTicket {
  ticketKey: string;
  title: string;
  type: TicketType;
  priority: TicketPriority;
  status: TicketStatus;
  blockedBy: string[];
  files: string[];
  context?: string;
  precheck?: string;
  contracts: string[];
  tasks: ParsedHandoffTask[];
  verify?: string;
  guard?: string;
}

export interface ParseHandoffOptions {
  keyPrefix?: string;
}

export interface UpstreamDelta {
  taskKey: string;
  title?: string;
  handoffDelta: string;
}

export type UpstreamDeltaInput = readonly UpstreamDelta[] | Readonly<Record<string, string>>;

const TICKET_TYPES: readonly TicketType[] = ['feature', 'bug', 'chore', 'spike', 'refactor', 'docs'];
const TICKET_STATUSES: readonly TicketStatus[] = [
  'backlog',
  'ready',
  'in_progress',
  'in_review',
  'done',
];
const PRIORITY_ALIASES: Readonly<Record<string, TicketPriority>> = {
  p0: 'critical',
  p1: 'high',
  p2: 'medium',
  p3: 'low',
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
};

const EMPTY_TOKENS = new Set(['none', 'n/a', 'na', '-', '']);

const TICKET_HEADING_RE = /^(?:#{1,6}\s*)?(?:ticket\s+(\d+)|([A-Za-z][A-Za-z0-9_-]*-\d+)|t(\d+))\s*[:\-–]\s*(.+)$/i;
const LABEL_RE = /^(?:[-*+]\s+)?(?:#{1,6}\s*)?(?:\*\*)?([A-Za-z][A-Za-z0-9 _/-]*?)(?:\*\*)?\s*:\s*(.*)$/;
const BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const TASK_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s*)?(.*)$/;
const BLOCKED_BY_RE = /[([{]\s*blocked\s*by\s*:\s*([^)\]}]+)[)\]}]\s*$/i;
const TASK_VERIFY_RE = /^[ \t]+(?:verify|verification)[ \t]*:[ \t]*(.*)$/i;
const TASK_KEY_RE = /^([A-Za-z0-9_-]+)\.T([1-9]\d*)$/;
const H1_HEADING_RE = /^\s*#(?!#)\s+(.+?)\s*$/;
const BLOCKER_KEY_RE = /^(?:[A-Za-z][A-Za-z0-9_-]*-\d+|t\d+)(?:\.T[1-9]\d*)?$/i;

function stripInline(value: string): string {
  return value.replace(/`/g, '').trim();
}

function normalizeLabel(raw: string): string {
  return raw
    .replace(/[*#]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isBlank(value: string): boolean {
  return EMPTY_TOKENS.has(value.trim().toLowerCase());
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((part) => stripInline(part))
    .filter((part) => part.length > 0 && !isBlank(part));
}

function normalizeBlockerRef(raw: string, keyPrefix?: string): string {
  const value = stripInline(raw);
  const ticketMatch = /^ticket\s+(\d+)$/i.exec(value);
  if (ticketMatch) {
    const num = ticketMatch[1];
    return keyPrefix ? `${keyPrefix}-${num}` : `T${num}`;
  }
  return value;
}

function parseBlockers(value: string, keyPrefix?: string): string[] {
  if (isBlank(value)) return [];
  const hasExplicitDelimiter = value.includes(',') || value.includes(';');
  let parts: string[];
  if (hasExplicitDelimiter) {
    parts = value.split(/[;,]/);
  } else {
    const tokens = value.trim().split(/\s+/);
    const allKeys = tokens.length > 1 && tokens.every((token) => BLOCKER_KEY_RE.test(stripInline(token)));
    parts = allKeys ? tokens : [value];
  }
  return parts
    .map((part) => normalizeBlockerRef(part, keyPrefix))
    .filter((part) => part.length > 0 && !isBlank(part));
}

function parseFiles(value: string): string[] {
  if (isBlank(value)) return [];
  return splitList(value);
}

function parseContracts(value: string): string[] {
  if (isBlank(value)) return [];
  return splitList(value);
}

function parseOptionalText(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0 || isBlank(trimmed)) return undefined;
  return trimmed;
}

function parseType(value: string): TicketType {
  const normalized = value.trim().toLowerCase();
  const match = TICKET_TYPES.find((type) => type === normalized);
  return match ?? 'feature';
}

function parsePriority(value: string): TicketPriority {
  const normalized = value.trim().toLowerCase();
  return PRIORITY_ALIASES[normalized] ?? 'medium';
}

function parseStatus(value: string): TicketStatus {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, '_');
  const match = TICKET_STATUSES.find((status) => status === normalized);
  return match ?? 'backlog';
}

function splitExplicitTaskKey(value: string): { taskKey: string; title: string } | undefined {
  const match = TASK_KEY_RE.exec(value);
  if (match) return { taskKey: value, title: '' };
  const prefixed = /^([A-Za-z0-9_-]+\.T[1-9]\d*)\s*(?:[:.]|\s-\s)\s*(.+)$/.exec(value);
  if (prefixed) return { taskKey: prefixed[1] ?? '', title: (prefixed[2] ?? '').trim() };
  return undefined;
}

function parseTasks(lines: readonly string[], ticketKey: string): ParsedHandoffTask[] {
  const tasks: ParsedHandoffTask[] = [];
  let currentTask: ParsedHandoffTask | undefined;
  for (const line of lines) {
    const match = TASK_ITEM_RE.exec(line);
    if (!match) {
      if (currentTask !== undefined) {
        const verifyMatch = TASK_VERIFY_RE.exec(line);
        if (verifyMatch) {
          const value = parseOptionalText(verifyMatch[1] ?? '');
          if (value !== undefined) {
            currentTask.verify = currentTask.verify === undefined ? value : currentTask.verify + '\n' + value;
          }
        }
      }
      continue;
    }
    const done = (match[1] ?? '').trim().toLowerCase() === 'x';
    let title = stripInline(match[2] ?? '');
    if (title.length === 0) continue;

    let blockedBy: string[] = [];
    const blockedMatch = BLOCKED_BY_RE.exec(title);
    if (blockedMatch) {
      blockedBy = parseBlockers(blockedMatch[1] ?? '');
      title = title.slice(0, blockedMatch.index).trim();
    }

    const explicit = splitExplicitTaskKey(title);
    const taskKey = explicit?.taskKey ?? `${ticketKey}.T${tasks.length + 1}`;
    const taskTitle = explicit ? explicit.title : title;
    if (taskTitle.length === 0 && explicit === undefined) continue;

    currentTask = { taskKey, title: taskTitle, isDone: done, blockedBy };
    tasks.push(currentTask);
  }
  return tasks;
}

function parseTicketBlock(
  heading: string,
  body: readonly string[],
  options: ParseHandoffOptions | undefined,
): ParsedHandoffTicket {
  const headingMatch = TICKET_HEADING_RE.exec(heading);
  let ticketKey = 'T1';
  let title = heading.trim();
  if (headingMatch) {
    const numeric = headingMatch[1] ?? headingMatch[3];
    const explicit = headingMatch[2];
    if (numeric !== undefined) {
      ticketKey = options?.keyPrefix ? `${options.keyPrefix}-${numeric}` : `T${numeric}`;
    } else if (explicit !== undefined) {
      ticketKey = explicit;
    }
    title = (headingMatch[4] ?? '').trim();
  }

  const ticket: ParsedHandoffTicket = {
    ticketKey,
    title,
    type: 'feature',
    priority: 'medium',
    status: 'backlog',
    blockedBy: [],
    files: [],
    contracts: [],
    tasks: [],
  };

  let current: keyof ParsedHandoffTicket | undefined;
  let buffer: string[] = [];

  const flush = (): void => {
    if (current === undefined) return;
    const value = buffer.join('\n').trim();
    switch (current) {
      case 'type':
        ticket.type = parseType(value);
        break;
      case 'priority':
        ticket.priority = parsePriority(value);
        break;
      case 'status':
        ticket.status = parseStatus(value);
        break;
      case 'blockedBy':
        ticket.blockedBy = parseBlockers(value, options?.keyPrefix);
        break;
      case 'files':
        ticket.files = parseFiles(value);
        break;
      case 'context':
        ticket.context = parseOptionalText(value);
        break;
      case 'precheck':
        ticket.precheck = parseOptionalText(value);
        break;
      case 'contracts':
        ticket.contracts = parseContracts(value);
        break;
      case 'tasks':
        ticket.tasks = parseTasks(buffer, ticketKey);
        break;
      case 'verify':
        ticket.verify = parseOptionalText(value);
        break;
      case 'guard':
        ticket.guard = parseOptionalText(value);
        break;
      default:
        break;
    }
    buffer = [];
  };

  for (const line of body) {
    const labelMatch = LABEL_RE.exec(line);
    const field = labelMatch ? resolveField(labelMatch[1] ?? '') : undefined;
    if (labelMatch && field !== undefined) {
      flush();
      current = field;
      buffer = [(labelMatch[2] ?? '').trim()];
      continue;
    }
    if (current !== undefined) {
      buffer.push(line);
    }
  }
  flush();

  return ticket;
}

function resolveField(label: string): keyof ParsedHandoffTicket | undefined {
  const normalized = normalizeLabel(label);
  switch (normalized) {
    case 'type':
    case 'kind':
    case 'category':
      return 'type';
    case 'priority':
    case 'severity':
    case 'urgency':
      return 'priority';
    case 'status':
      return 'status';
    case 'blocked by':
    case 'blockedby':
    case 'dependencies':
    case 'depends on':
    case 'blockers':
      return 'blockedBy';
    case 'files':
    case 'target files':
    case 'affected files':
    case 'files to modify':
    case 'files to touch':
    case 'scope':
      return 'files';
    case 'context':
    case 'context budget':
    case 'budget':
      return 'context';
    case 'precheck':
    case 'pre check':
    case 'preconditions':
    case 'prerequisites':
    case 'before starting':
    case 'pre flight':
      return 'precheck';
    case 'contracts':
    case 'interfaces':
    case 'invariants':
    case 'api contracts':
    case 'data contracts':
    case 'specs':
    case 'acceptance criteria':
      return 'contracts';
    case 'tasks':
    case 'checklist':
    case 'subtasks':
    case 'action items':
    case 'steps':
    case 'implementation steps':
    case 'work items':
      return 'tasks';
    case 'verify':
    case 'verification':
    case 'verification command':
    case 'test':
    case 'tests':
    case 'test plan':
    case 'check':
      return 'verify';
    case 'guard':
    case 'guardrails':
    case 'edge cases':
    case 'constraints':
    case 'safety':
    case 'caveats':
      return 'guard';
    default:
      return undefined;
  }
}

function isTicketHeading(line: string): boolean {
  return TICKET_HEADING_RE.test(line.trim());
}

function splitTickets(markdown: string): { heading: string; body: string[] }[] {
  const lines = markdown.split('\n');
  const blocks: { heading: string; body: string[] }[] = [];
  let current: { heading: string; body: string[] } | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (isTicketHeading(trimmed)) {
      if (current) blocks.push(current);
      current = { heading: trimmed, body: [] };
      continue;
    }
    if (trimmed === '---' && current) {
      blocks.push(current);
      current = undefined;
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) blocks.push(current);
  return blocks;
}

export function extractHandoffHeading(markdown: string): string | undefined {
  const normalized = markdown.replace(/\r\n/g, '\n');
  let inFence = false;
  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = H1_HEADING_RE.exec(line);
    if (match) {
      const heading = stripInline(match[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      if (heading.length > 0) return heading;
    }
  }
  return undefined;
}

export function parseHandoffMarkdown(
  raw: string,
  options?: ParseHandoffOptions,
): ParsedHandoffTicket[] {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (normalized.trim().length === 0) return [];

  const blocks = splitTickets(normalized);
  if (blocks.length === 0) {
    return [parseTicketBlock('', normalized.split('\n'), options)];
  }
  return blocks.map((block) => parseTicketBlock(block.heading, block.body, options));
}

function collectUpstreamDeltas(
  ticket: Ticket,
  task: TicketTask | null,
  upstreamDeltas: UpstreamDeltaInput | undefined,
): UpstreamDelta[] {
  const merged = new Map<string, UpstreamDelta>();

  const add = (delta: UpstreamDelta): void => {
    if (delta.handoffDelta.trim().length === 0) return;
    if (merged.has(delta.taskKey)) return;
    merged.set(delta.taskKey, delta);
  };

  if (upstreamDeltas) {
    if (Array.isArray(upstreamDeltas)) {
      for (const delta of upstreamDeltas as readonly UpstreamDelta[]) add(delta);
    } else {
      const record = upstreamDeltas as Readonly<Record<string, string>>;
      for (const [taskKey, handoffDelta] of Object.entries(record)) {
        add({ taskKey, handoffDelta });
      }
    }
  }

  const blockerKeys = new Set([...ticket.blockedBy, ...(task ? task.blockedBy : [])]);
  for (const candidate of ticket.tasks) {
    if (!blockerKeys.has(candidate.taskKey)) continue;
    const delta = candidate.handoffDelta;
    if (delta === undefined || delta.trim().length === 0) continue;
    add({ taskKey: candidate.taskKey, title: candidate.title, handoffDelta: delta });
  }

  return [...merged.values()];
}

function resolveBlockers(ticket: Ticket, task: TicketTask | null): string[] {
  const refs = [...ticket.blockedBy, ...(task ? task.blockedBy : [])];
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const ref of refs) {
    if (seen.has(ref)) continue;
    seen.add(ref);

    const match = TASK_KEY_RE.exec(ref);
    if (match && match[1] === ticket.ticketKey) {
      const target = ticket.tasks.find((candidate) => candidate.taskKey === ref);
      if (target) {
        const state = target.isDone ? '[done]' : '[pending]';
        lines.push(`${ref} ${state} ${target.title}`.trim());
        continue;
      }
    }
    lines.push(`${ref} [external]`);
  }

  return lines;
}

export function formatHydratedTaskPrompt(
  ticket: Ticket,
  task: TicketTask | null,
  upstreamDeltas?: UpstreamDeltaInput,
  sprintInvariantLine?: string,
  unresolvedBlockers?: readonly string[],
): string {
  const lines: string[] = [];
  lines.push(task ? `VibeBoard Ref: ${ticket.ticketKey} / ${task.taskKey}` : `VibeBoard Ref: ${ticket.ticketKey}`);

  const cleanedUnresolvedBlockers: string[] = [];
  const seenUnresolved = new Set<string>();
  for (const rawBlocker of unresolvedBlockers ?? []) {
    const trimmed = rawBlocker.trim();
    if (!trimmed || seenUnresolved.has(trimmed)) continue;
    seenUnresolved.add(trimmed);
    cleanedUnresolvedBlockers.push(trimmed);
  }
  if (cleanedUnresolvedBlockers.length > 0) {
    lines.push(
      `WARNING: BLOCKED BY ${cleanedUnresolvedBlockers.join(', ')} — do not start until upstream blockers complete.`,
    );
  }

  const trimmedSprint = sprintInvariantLine?.trim();
  if (trimmedSprint) {
    lines.push(
      /^Sprint Invariants:/i.test(trimmedSprint)
        ? trimmedSprint
        : `Sprint Invariants: ${trimmedSprint}`,
    );
  }

  lines.push(`Ticket: ${ticket.ticketKey} — ${ticket.title}`);
  if (task) {
    lines.push(`Task: ${task.taskKey} — ${task.title}`);
    if (task.verify !== undefined && task.verify.trim().length > 0) {
      lines.push(`Task Verify: ${task.verify.trim()}`);
    }
  } else if (ticket.tasks.length > 0) {
    lines.push('Tasks:');
    for (const candidate of ticket.tasks) {
      const mark = candidate.isDone ? 'x' : ' ';
      lines.push(`- [${mark}] ${candidate.taskKey} — ${candidate.title}`);
    }
  }

  const invariants: string[] = [];
  if (ticket.files.length > 0) invariants.push(`Files: ${ticket.files.join(', ')}`);
  if (ticket.context !== undefined && ticket.context.trim().length > 0) {
    invariants.push(`Context: ${ticket.context}`);
  }
  if (ticket.precheck !== undefined && ticket.precheck.trim().length > 0) {
    invariants.push(`Precheck: ${ticket.precheck}`);
  }
  if (ticket.contracts.length > 0) invariants.push(`Contracts: ${ticket.contracts.join(', ')}`);
  if (ticket.verify !== undefined && ticket.verify.trim().length > 0) {
    invariants.push(`${task ? 'Ticket Verify (final gate)' : 'Verify'}: ${ticket.verify}`);
  }
  if (ticket.guard !== undefined && ticket.guard.trim().length > 0) {
    invariants.push(`Guard: ${ticket.guard}`);
  }
  if (invariants.length > 0) {
    lines.push('Parent Invariants:');
    for (const invariant of invariants) lines.push(`- ${invariant}`);
  }

  const blockers = resolveBlockers(ticket, task);
  if (blockers.length > 0) {
    lines.push('Resolved Blockers:');
    for (const blocker of blockers) lines.push(`- ${blocker}`);
  } else {
    lines.push('Resolved Blockers: None');
  }

  const deltas = collectUpstreamDeltas(ticket, task, upstreamDeltas);
  if (deltas.length > 0) {
    lines.push('Upstream Handoff Deltas:');
    for (const delta of deltas) {
      const label = delta.title ? `${delta.taskKey} — ${delta.title}` : delta.taskKey;
      lines.push(`- ${label}: ${delta.handoffDelta}`);
    }
  }

  return lines.join('\n');
}
