import type {
  SprintStatus,
  Ticket,
  TicketLog,
  TicketLogKind,
  TicketPriority,
  TicketSource,
  TicketStatus,
  TicketTask,
  TicketType,
} from '@vibeboard/shared';
import {
  asNullableString,
  asNumber,
  asString,
  asStringArray,
  parseFrontmatter,
  serializeFrontmatter,
  type YamlMapping,
} from './yaml.js';

export const PROJECT_NOTE_FILENAME = '_project.md';
export const TICKETS_DIR = 'Tickets';
export const SPRINTS_DIR = 'Sprints';
export const ATTACHMENTS_DIR = 'Attachments';
export const PROJECT_TAG = 'vibeboard/project';
export const SPRINT_TAG = 'vibeboard/sprint';
export const TICKET_TAG = 'vibeboard/ticket';

export const NOTES_PLACEHOLDER = '_Scratch space — edits here are preserved verbatim by VibeBoard._';
export const TASKS_PLACEHOLDER = '_No tasks yet._';
export const LOG_PLACEHOLDER = '_No activity recorded yet._';

export interface ProjectNoteData {
  id: string;
  slug: string;
  name: string;
  keyPrefix: string;
  description?: string;
  repoPath?: string;
  nextTicketNumber: number;
  boardVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface SprintNoteData {
  id: string;
  projectId: string;
  name: string;
  goal?: string;
  status: SprintStatus;
  orderIndex: number;
  startedAt?: string;
  endedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomSection {
  heading: string;
  body: string;
}

export interface ParsedTicketNote {
  ticket: Ticket;
  logs: TicketLog[];
  customSections: CustomSection[];
  /** Monotonic per-ticket task counter persisted as `next_task_number`. */
  nextTaskNumber?: number;
}

export interface SerializeTicketOptions {
  customSections?: readonly CustomSection[];
  notes?: string;
  /** Only written when provided so untouched ticket notes stay byte-identical. */
  nextTaskNumber?: number;
}

const PROJECT_FRONTMATTER_ORDER = [
  'id', 'slug', 'name', 'key_prefix', 'description', 'repo_path',
  'next_ticket_number', 'board_version', 'created_at', 'updated_at', 'tags',
] as const;

const SPRINT_FRONTMATTER_ORDER = [
  'id', 'project_id', 'name', 'goal', 'status', 'order_index',
  'started_at', 'ended_at', 'created_at', 'updated_at', 'tags',
] as const;

const TICKET_FRONTMATTER_ORDER = [
  'id', 'project_id', 'sprint_id', 'ticket_key', 'title', 'type', 'priority',
  'status', 'position', 'claimed_by', 'source', 'source_harness', 'blocked_by',
  'external_blockers', 'files', 'contracts', 'next_task_number', 'created_at', 'updated_at', 'tags',
] as const;

const KNOWN_TICKET_SECTIONS = new Set([
  'tasks', 'precheck', 'verify', 'guard', 'notes', 'activity log',
]);

const WIKILINK_RE = /^\[\[\s*([^\]|#]+?)(?:\s*[|#][^\]]*)?\s*\]\]$/;

export function toWikilink(ref: string): string {
  const trimmed = ref.trim();
  if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) return trimmed;
  return '[[' + trimmed + ']]';
}

export function fromWikilink(value: string): string {
  const trimmed = value.trim();
  const match = WIKILINK_RE.exec(trimmed);
  if (match) return (match[1] ?? '').trim();
  return trimmed
    .replace(/^\[\[/, '')
    .replace(/\]\]$/, '')
    .split('|')[0]!
    .split('#')[0]!
    .trim();
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_]*)="([^"]*)"/g;
  let match: RegExpExecArray | null = re.exec(raw);
  while (match !== null) {
    attrs[match[1]!] = unescapeAttr(match[2] ?? '');
    match = re.exec(raw);
  }
  return attrs;
}

function splitSections(body: string): { intro: string[]; sections: { heading: string; lines: string[] }[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const intro: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) inFence = !inFence;

    if (!inFence) {
      const headingMatch = /^##\s+(.+?)\s*$/.exec(line);
      if (headingMatch) {
        if (current) sections.push(current);
        current = { heading: (headingMatch[1] ?? '').trim(), lines: [] };
        continue;
      }
    }

    if (current) current.lines.push(line);
    else intro.push(line);
  }

  if (current) sections.push(current);
  return { intro, sections };
}

function trimBlankEdges(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? '').trim().length === 0) start += 1;
  while (end > start && (lines[end - 1] ?? '').trim().length === 0) end -= 1;
  return lines
    .slice(start, end)
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n');
}

/* --------------------------------- project -------------------------------- */

export function serializeProjectNote(data: ProjectNoteData): string {
  const fm: YamlMapping = {
    id: data.id,
    slug: data.slug,
    name: data.name,
    key_prefix: data.keyPrefix,
    description: data.description ?? null,
    repo_path: data.repoPath ?? null,
    next_ticket_number: data.nextTicketNumber,
    board_version: data.boardVersion,
    created_at: data.createdAt,
    updated_at: data.updatedAt,
    tags: [PROJECT_TAG],
  };

  const lines: string[] = [];
  lines.push('# ' + data.name);
  lines.push('');
  lines.push(
    data.description && data.description.trim().length > 0
      ? data.description.trim()
      : 'VibeBoard project board backed by an Obsidian vault.',
  );
  lines.push('');
  lines.push('## Board');
  lines.push('');
  lines.push('- Board view: [[Board.base]]');
  lines.push('- Sprint notes live in `' + SPRINTS_DIR + '/`.');
  lines.push('- Ticket notes live in `' + TICKETS_DIR + '/` and are named by ticket key only (e.g. `VB-12.md`).');
  lines.push('');
  lines.push('## Conventions');
  lines.push('');
  lines.push('- Ticket key prefix: `' + data.keyPrefix + '`');
  lines.push('- Blockers are written as Obsidian wikilinks, e.g. `[[VB-11]]`.');
  lines.push('- Everything below this line is free-form: edit it however you like.');
  lines.push('');

  return serializeFrontmatter(fm, PROJECT_FRONTMATTER_ORDER) + lines.join('\n');
}

export function parseProjectNote(raw: string): ProjectNoteData | null {
  const { data } = parseFrontmatter(raw);
  const id = asString(data['id']);
  if (!id) return null;

  return {
    id,
    slug: asString(data['slug']) ?? id,
    name: asString(data['name']) ?? id,
    keyPrefix: asString(data['key_prefix']) ?? 'VB',
    description: asNullableString(data['description']) ?? undefined,
    repoPath: asNullableString(data['repo_path']) ?? undefined,
    nextTicketNumber: Math.max(1, asNumber(data['next_ticket_number'], 1)),
    boardVersion: Math.max(0, asNumber(data['board_version'], 0)),
    createdAt: asString(data['created_at']) ?? new Date(0).toISOString(),
    updatedAt: asString(data['updated_at']) ?? new Date(0).toISOString(),
  };
}

/* ---------------------------------- sprint -------------------------------- */

export function serializeSprintNote(data: SprintNoteData): string {
  const fm: YamlMapping = {
    id: data.id,
    project_id: data.projectId,
    name: data.name,
    goal: data.goal ?? null,
    status: data.status,
    order_index: data.orderIndex,
    started_at: data.startedAt ?? null,
    ended_at: data.endedAt ?? null,
    created_at: data.createdAt,
    updated_at: data.updatedAt,
    tags: [SPRINT_TAG],
  };

  const lines: string[] = [];
  lines.push('# ' + data.name);
  lines.push('');
  if (data.goal && data.goal.trim().length > 0) {
    lines.push('> ' + data.goal.trim().split('\n').join('\n> '));
    lines.push('');
  }
  lines.push('## Goal');
  lines.push('');
  lines.push(data.goal && data.goal.trim().length > 0 ? data.goal.trim() : '_No goal recorded for this sprint._');
  lines.push('');
  lines.push('## Tickets');
  lines.push('');
  lines.push('_Ticket membership lives on each ticket note via `sprint_id`._');
  lines.push('');

  return serializeFrontmatter(fm, SPRINT_FRONTMATTER_ORDER) + lines.join('\n');
}

export function parseSprintNote(raw: string): SprintNoteData | null {
  const { data } = parseFrontmatter(raw);
  const id = asString(data['id']);
  if (!id) return null;

  const statusRaw = asString(data['status']) ?? 'active';
  const validStatuses: readonly SprintStatus[] = ['planned', 'active', 'completed', 'archived'];
  const status = (validStatuses as readonly string[]).includes(statusRaw)
    ? (statusRaw as SprintStatus)
    : 'active';

  return {
    id,
    projectId: asString(data['project_id']) ?? '',
    name: asString(data['name']) ?? id,
    goal: asNullableString(data['goal']) ?? undefined,
    status,
    orderIndex: asNumber(data['order_index'], 0),
    startedAt: asNullableString(data['started_at']) ?? undefined,
    endedAt: asNullableString(data['ended_at']) ?? undefined,
    createdAt: asString(data['created_at']) ?? new Date(0).toISOString(),
    updatedAt: asString(data['updated_at']) ?? new Date(0).toISOString(),
  };
}

/* ---------------------------------- ticket -------------------------------- */

function serializeTaskLine(task: TicketTask): string[] {
  const attrs: string[] = [
    'id="' + escapeAttr(task.id) + '"',
    'order="' + task.orderIndex + '"',
    'blocked_by="' + escapeAttr(task.blockedBy.join(',')) + '"',
  ];
  if (task.completedAt !== undefined) attrs.push('completed="' + escapeAttr(task.completedAt) + '"');
  if (task.verifyVerdict !== undefined) attrs.push('verdict="' + escapeAttr(task.verifyVerdict) + '"');
  if (task.verifiedBy !== undefined) attrs.push('verified_by="' + escapeAttr(task.verifiedBy) + '"');
  if (task.verifyEvidence !== undefined) {
    attrs.push('evidence="' + escapeAttr(JSON.stringify(task.verifyEvidence)) + '"');
  }

  const lines = [
    '- [' + (task.isDone ? 'x' : ' ') + '] **' + task.taskKey + '**: ' + task.title +
      ' <!-- vb:task ' + attrs.join(' ') + ' -->',
  ];

  if (task.verify !== undefined && task.verify.trim().length > 0) {
    for (const raw of task.verify.replace(/\r\n/g, '\n').split('\n')) {
      const value = raw.trim();
      if (value.length > 0) lines.push('  Verify: ' + value);
    }
  }

  if (task.handoffDelta !== undefined && task.handoffDelta.trim().length > 0) {
    lines.push('  > Handoff Delta:');
    for (const raw of task.handoffDelta.replace(/\r\n/g, '\n').split('\n')) {
      lines.push(raw.trim().length === 0 ? '  >' : '  > ' + raw);
    }
  }

  return lines;
}

function serializeLogLine(log: TicketLog): string {
  const attrs: string[] = [
    'id="' + escapeAttr(log.id) + '"',
    'kind="' + escapeAttr(log.kind) + '"',
    'actor="' + escapeAttr(log.actor) + '"',
  ];
  if (log.taskKey !== undefined) attrs.push('task_key="' + escapeAttr(log.taskKey) + '"');
  const prUrl = log.metadata !== undefined && typeof log.metadata['prUrl'] === 'string'
    ? (log.metadata['prUrl'] as string)
    : undefined;
  if (prUrl !== undefined) attrs.push('pr_url="' + escapeAttr(prUrl) + '"');

  const message = log.message.replace(/\r?\n/g, ' ').trim();
  return '- ' + log.createdAt + ' — `' + log.kind + '` (' + log.actor + '): ' + message +
    ' <!-- vb:log ' + attrs.join(' ') + ' -->';
}

export function serializeTicketNote(
  ticket: Ticket,
  logs: readonly TicketLog[] = [],
  options: SerializeTicketOptions = {},
): string {
  const keyPrefix = ticket.ticketKey.split('-')[0] ?? 'VB';

  const fm: YamlMapping = {
    id: ticket.id,
    project_id: ticket.projectId,
    sprint_id: ticket.sprintId ?? null,
    ticket_key: ticket.ticketKey,
    title: ticket.title,
    type: ticket.type,
    priority: ticket.priority,
    status: ticket.status,
    position: ticket.position,
    claimed_by: ticket.claimedBy ?? null,
    source: ticket.source,
    source_harness: ticket.sourceHarness ?? null,
    blocked_by: ticket.blockedBy.map(toWikilink),
    external_blockers: [...ticket.externalBlockers],
    files: [...ticket.files],
    contracts: [...ticket.contracts],
    ...(options.nextTaskNumber !== undefined ? { next_task_number: options.nextTaskNumber } : {}),
    created_at: ticket.createdAt,
    updated_at: ticket.updatedAt,
    tags: [TICKET_TAG, 'vibeboard/' + keyPrefix],
  };

  const lines: string[] = [];
  lines.push('# ' + ticket.ticketKey + ': ' + ticket.title);
  lines.push('');

  lines.push('## Tasks');
  lines.push('');
  const orderedTasks = [...ticket.tasks].sort((a, b) =>
    a.orderIndex === b.orderIndex ? a.taskKey.localeCompare(b.taskKey) : a.orderIndex - b.orderIndex,
  );
  if (orderedTasks.length === 0) {
    lines.push(TASKS_PLACEHOLDER);
  } else {
    for (const task of orderedTasks) lines.push(...serializeTaskLine(task));
  }
  lines.push('');

  lines.push('## Precheck');
  lines.push('');
  lines.push(ticket.precheck && ticket.precheck.trim().length > 0 ? ticket.precheck.trim() : '_None._');
  lines.push('');

  lines.push('## Verify');
  lines.push('');
  lines.push(ticket.verify && ticket.verify.trim().length > 0 ? ticket.verify.trim() : '_None._');
  lines.push('');

  lines.push('## Guard');
  lines.push('');
  lines.push(ticket.guard && ticket.guard.trim().length > 0 ? ticket.guard.trim() : '_None._');
  lines.push('');

  lines.push('## Notes');
  lines.push('');
  const notesBody = (options.notes ?? ticket.notes ?? '').replace(/\r\n/g, '\n').trim();
  lines.push(notesBody.length > 0 ? notesBody : NOTES_PLACEHOLDER);
  lines.push('');

  lines.push('## Activity Log');
  lines.push('');
  if (logs.length === 0) {
    lines.push(LOG_PLACEHOLDER);
  } else {
    for (const log of logs) lines.push(serializeLogLine(log));
  }
  lines.push('');

  for (const section of options.customSections ?? []) {
    lines.push('## ' + section.heading);
    lines.push('');
    if (section.body.trim().length > 0) {
      lines.push(section.body.trim());
      lines.push('');
    }
  }

  const hasContextSection = (options.customSections ?? []).some((section) => section.heading.toLowerCase() === 'context');
  if (!hasContextSection && ticket.context !== undefined && ticket.context.trim().length > 0) {
    lines.push('## Context');
    lines.push('');
    lines.push(ticket.context.trim());
    lines.push('');
  }
  return serializeFrontmatter(fm, TICKET_FRONTMATTER_ORDER) + lines.join('\n');
}

function parseTaskSection(lines: readonly string[], ticketId: string, ticketKey: string): TicketTask[] {
  const tasks: TicketTask[] = [];
  const TASK_LINE_RE = /^\s*-\s*\[([ xX])\]\s*(.*)$/;
  const COMMENT_RE = /<!--\s*vb:task\s+(.*?)\s*-->/;

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    const match = TASK_LINE_RE.exec(line);
    if (!match) {
      index += 1;
      continue;
    }

    const isDone = (match[1] ?? '').trim().toLowerCase() === 'x';
    let rest = (match[2] ?? '').trim();

    const commentMatch = COMMENT_RE.exec(rest);
    const attrs = commentMatch ? parseAttrs(commentMatch[1] ?? '') : {};
    if (commentMatch) rest = rest.slice(0, commentMatch.index).trim();

    const labelMatch = /^\*\*(.+?)\*\*\s*:\s*(.*)$/.exec(rest);
    const taskKey = attrs['key'] ?? (labelMatch ? (labelMatch[1] ?? '').trim() : ticketKey + '.T' + (tasks.length + 1));
    const title = labelMatch ? (labelMatch[2] ?? '').trim() : rest;
    const orderIndex = attrs['order'] !== undefined ? Number(attrs['order']) : tasks.length;
    const blockedBy = (attrs['blocked_by'] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    const verdictAttr = attrs['verdict'];
    const verifyVerdict = verdictAttr === 'pass' || verdictAttr === 'fail' ? verdictAttr : undefined;
    let verifyEvidence: string | undefined;
    if (attrs['evidence'] !== undefined) {
      const rawEvidence = attrs['evidence']!;
      try {
        const decoded: unknown = JSON.parse(rawEvidence);
        verifyEvidence = typeof decoded === 'string' ? decoded : rawEvidence;
      } catch {
        verifyEvidence = rawEvidence;
      }
    }

    const verifyLines: string[] = [];
    const deltaLines: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const nextLine = lines[cursor] ?? '';
      const verifyMatch = /^[ \t]+Verify[ \t]*:[ \t]*(.*)$/i.exec(nextLine);
      if (verifyMatch) {
        const value = (verifyMatch[1] ?? '').trim();
        if (value.length > 0) verifyLines.push(value);
        cursor += 1;
        continue;
      }
      if (/^\s+>/.test(nextLine)) {
        deltaLines.push(nextLine.replace(/^\s+>\s?/, ''));
        cursor += 1;
        continue;
      }
      break;
    }

    const verify = verifyLines.length > 0 ? verifyLines.join('\n') : undefined;

    let handoffDelta: string | undefined;
    if (deltaLines.length > 0) {
      const first = (deltaLines[0] ?? '').trim();
      const payload = /^handoff\s+delta:?$/i.test(first) ? deltaLines.slice(1) : deltaLines;
      const joined = payload.join('\n').trim();
      if (joined.length > 0) handoffDelta = joined;
    }

    tasks.push({
      id: attrs['id'] ?? ticketId + '_task_' + taskKey,
      ticketId,
      taskKey,
      orderIndex: Number.isFinite(orderIndex) ? orderIndex : tasks.length,
      title,
      isDone,
      blockedBy,
      ...(verify !== undefined ? { verify } : {}),
      ...(handoffDelta !== undefined ? { handoffDelta } : {}),
      ...(attrs['completed'] !== undefined ? { completedAt: attrs['completed'] } : {}),
      ...(verifyVerdict !== undefined ? { verifyVerdict } : {}),
      ...(attrs['verified_by'] !== undefined ? { verifiedBy: attrs['verified_by'] } : {}),
      ...(verifyEvidence !== undefined ? { verifyEvidence } : {}),
    });

    index = cursor;
  }

  return tasks;
}

function parseLogSection(lines: readonly string[], ticketId: string, ticketKey: string): TicketLog[] {
  const logs: TicketLog[] = [];
  const COMMENT_RE = /<!--\s*vb:log\s+(.*?)\s*-->/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('-')) continue;
    const commentMatch = COMMENT_RE.exec(trimmed);
    const attrs = commentMatch ? parseAttrs(commentMatch[1] ?? '') : {};
    const text = (commentMatch ? trimmed.slice(0, commentMatch.index) : trimmed)
      .replace(/^-\s*/, '')
      .trim();
    if (text.length === 0) continue;

    const parts = text.split(' — ');
    const createdAt = parts.length > 1 && /^\d{4}-\d{2}-\d{2}T/.test(parts[0] ?? '') ? parts[0]!.trim() : '';
    const remainder = createdAt.length > 0 ? parts.slice(1).join(' — ') : text;

    const kindMatch = /^`([^`]+)`\s*\(([^)]*)\):\s*([\s\S]*)$/.exec(remainder);
    const kind = (attrs['kind'] ?? (kindMatch ? kindMatch[1] : 'system')) as TicketLogKind;
    const actor = attrs['actor'] ?? (kindMatch ? kindMatch[2] ?? 'system' : 'system');
    const message = (kindMatch ? kindMatch[3] ?? '' : remainder).trim();

    const metadata: Record<string, unknown> = {};
    if (attrs['pr_url'] !== undefined) metadata['prUrl'] = attrs['pr_url'];

    logs.push({
      id: attrs['id'] ?? 'log_' + logs.length,
      ticketId,
      ticketKey,
      ...(attrs['task_key'] !== undefined ? { taskKey: attrs['task_key'] } : {}),
      actor,
      kind,
      message,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      createdAt: createdAt.length > 0 ? createdAt : new Date(0).toISOString(),
    });
  }

  return logs;
}

const TICKET_STATUSES: readonly TicketStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];
const TICKET_TYPES: readonly TicketType[] = ['feature', 'bug', 'chore', 'spike', 'refactor', 'docs'];
const TICKET_PRIORITIES: readonly TicketPriority[] = ['critical', 'high', 'medium', 'low'];
const TICKET_SOURCES: readonly TicketSource[] = ['manual', 'handoff_paste', 'mcp', 'import'];

function pickEnum<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  if (raw === undefined) return fallback;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

export function parseTicketNote(raw: string): ParsedTicketNote | null {
  const { data, body } = parseFrontmatter(raw);
  const ticketKey = asString(data['ticket_key']);
  const id = asString(data['id']);
  if (!ticketKey || !id) return null;

  const { sections } = splitSections(body);
  const byName = new Map<string, string[]>();
  for (const section of sections) byName.set(section.heading.toLowerCase(), section.lines);

  const tasks = parseTaskSection(byName.get('tasks') ?? [], id, ticketKey);
  const logs = parseLogSection(byName.get('activity log') ?? [], id, ticketKey);

  const notesRaw = trimBlankEdges(byName.get('notes') ?? []);
  const notes = notesRaw === NOTES_PLACEHOLDER ? undefined : notesRaw.length > 0 ? notesRaw : undefined;

  const optionalSection = (name: string): string | undefined => {
    const joined = trimBlankEdges(byName.get(name) ?? []);
    if (joined.length === 0 || joined === '_None._') return undefined;
    return joined;
  };

  const customSections: CustomSection[] = sections
    .filter((section) => !KNOWN_TICKET_SECTIONS.has(section.heading.toLowerCase()))
    .map((section) => ({ heading: section.heading, body: trimBlankEdges(section.lines) }));
  const contextSection = customSections.find((section) => section.heading.toLowerCase() === 'context' && section.body.trim().length > 0);

  const blockedBy = asStringArray(data['blocked_by']).map(fromWikilink).filter((ref) => ref.length > 0);
  const externalBlockers = asStringArray(data['external_blockers']).map(fromWikilink).filter((ref) => ref.length > 0);

  const sprintId = asNullableString(data['sprint_id']);
  const claimedBy = asNullableString(data['claimed_by']);
  const sourceHarness = asNullableString(data['source_harness']);

  const precheck = optionalSection('precheck');
  const verify = optionalSection('verify');
  const guard = optionalSection('guard');

  const rawNextTaskNumber = data['next_task_number'];
  const parsedNextTaskNumber = rawNextTaskNumber === undefined ? 0 : asNumber(rawNextTaskNumber, 0);
  const nextTaskNumber = parsedNextTaskNumber >= 1 ? parsedNextTaskNumber : undefined;

  const ticket: Ticket = {
    id,
    projectId: asString(data['project_id']) ?? '',
    sprintId: sprintId ?? null,
    ticketKey,
    title: asString(data['title']) ?? ticketKey,
    type: pickEnum(asString(data['type']), TICKET_TYPES, 'feature'),
    priority: pickEnum(asString(data['priority']), TICKET_PRIORITIES, 'medium'),
    status: pickEnum(asString(data['status']), TICKET_STATUSES, 'backlog'),
    position: asNumber(data['position'], 0),
    claimedBy: claimedBy ?? null,
    source: pickEnum(asString(data['source']), TICKET_SOURCES, 'manual'),
    sourceHarness: sourceHarness ?? undefined,
    blockedBy,
    externalBlockers,
    blocks: [],
    isBlocker: false,
    isBlocked: false,
    files: asStringArray(data['files']),
    ...(contextSection !== undefined ? { context: contextSection.body } : {}),
    ...(precheck !== undefined ? { precheck } : {}),
    contracts: asStringArray(data['contracts']),
    ...(verify !== undefined ? { verify } : {}),
    ...(guard !== undefined ? { guard } : {}),
    ...(notes !== undefined ? { notes } : {}),
    tasks,
    createdAt: asString(data['created_at']) ?? new Date(0).toISOString(),
    updatedAt: asString(data['updated_at']) ?? new Date(0).toISOString(),
  };

  return {
    ticket,
    logs,
    customSections,
    ...(nextTaskNumber !== undefined ? { nextTaskNumber } : {}),
  };
}

export function ticketNoteFilename(ticketKey: string): string {
  return ticketKey + '.md';
}
