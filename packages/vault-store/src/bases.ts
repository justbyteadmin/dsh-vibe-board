import { TICKET_TAG } from './markdown.js';

/**
 * Obsidian Bases (`.base`) document generator.
 *
 * The generated files are YAML documents consumed by Obsidian's Bases core
 * plugin. They are deterministic so re-running the generator produces no diff
 * churn inside the Google Drive synced vault.
 */

export const BOARD_BASE_FILENAME = 'Board.base';
export const BOARD_OVERVIEW_BASE_FILENAME = 'Board Overview.base';

const TABLE_COLUMNS = [
  'ticket_key',
  'title',
  'status',
  'priority',
  'claimed_by',
  'sprint_id',
  'blocked_by',
];

function tableOrderBlock(): string[] {
  return TABLE_COLUMNS.map((column) => '      - ' + column);
}

function ticketFilter(): string[] {
  return ["      - 'tags.contains(\"" + TICKET_TAG + "\")'"];
}

/**
 * Project-scoped base file written next to `_project.md`.
 */
export function renderProjectBoardBase(projectName: string): string {
  const lines: string[] = [];
  lines.push('# VibeBoard project board for ' + projectName);
  lines.push('filters:');
  lines.push('  and:');
  lines.push(...ticketFilter());
  lines.push('views:');
  lines.push('  - type: table');
  lines.push('    name: Board');
  lines.push('    order:');
  lines.push(...tableOrderBlock());
  lines.push('  - type: table');
  lines.push('    name: Status');
  lines.push('    groupBy:');
  lines.push('      property: status');
  lines.push('      direction: ASC');
  lines.push('    order:');
  lines.push(...tableOrderBlock());
  lines.push('  - type: table');
  lines.push('    name: Priority');
  lines.push('    groupBy:');
  lines.push('      property: priority');
  lines.push('      direction: ASC');
  lines.push('    order:');
  lines.push(...tableOrderBlock());
  lines.push('');
  return lines.join('\n');
}

/**
 * Vault-wide overview base spanning every VibeBoard ticket note.
 */
export function renderVaultOverviewBase(): string {
  const lines: string[] = [];
  lines.push('# VibeBoard vault overview');
  lines.push('filters:');
  lines.push('  and:');
  lines.push(...ticketFilter());
  lines.push('views:');
  lines.push('  - type: table');
  lines.push('    name: All Tickets');
  lines.push('    order:');
  lines.push(...tableOrderBlock());
  lines.push('  - type: table');
  lines.push('    name: In Progress');
  lines.push('    filters:');
  lines.push('      and:');
  lines.push('        - \'status == "in_progress"\'');
  lines.push('    order:');
  lines.push(...tableOrderBlock());
  lines.push('');
  return lines.join('\n');
}
