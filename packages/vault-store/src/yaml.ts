/**
 * Deterministic, strict YAML frontmatter parser & serializer.
 *
 * Deliberately dependency-free and intentionally narrow: it supports exactly the
 * subset of YAML that VibeBoard writes into Obsidian notes (scalars, string
 * arrays, empty arrays) so round-trips are byte-stable and safe to diff.
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | string[];
export type YamlMapping = Record<string, YamlValue | undefined>;

export interface ParsedFrontmatter {
  data: Record<string, YamlValue>;
  body: string;
  hadFrontmatter: boolean;
}

const FRONTMATTER_FENCE = '---';

const AMBIGUOUS_LITERALS = new Set([
  'null',
  '~',
  'true',
  'false',
  'yes',
  'no',
  'on',
  'off',
  'y',
  'n',
]);

const PLAIN_SAFE_RE = /^[A-Za-z0-9_./@+][A-Za-z0-9_./@+ ()|,;=<>-]*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Returns true when a string must be quoted to survive a YAML round-trip.
 */
export function needsQuoting(value: string): boolean {
  if (value.length === 0) return true;
  if (value !== value.trim()) return true;
  if (/[\u0000-\u001f\u007f]/.test(value)) return true;
  if (value.includes('\n') || value.includes('\r') || value.includes('\t')) return true;
  if (value.includes(': ') || value.endsWith(':')) return true;
  if (value.includes(' #')) return true;
  if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(value)) return true;
  if (AMBIGUOUS_LITERALS.has(value.toLowerCase())) return true;
  if (NUMERIC_RE.test(value)) return true;
  if (ISO_DATE_RE.test(value)) return true;
  if (!PLAIN_SAFE_RE.test(value)) return true;
  return false;
}

/**
 * Serializes a single scalar to its canonical YAML representation.
 */
export function serializeScalar(value: YamlValue): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[${value.map((item) => serializeScalar(item)).join(', ')}]`;
  }
  return needsQuoting(value) ? JSON.stringify(value) : value;
}

/**
 * Serializes a mapping into deterministic YAML frontmatter with LF endings.
 *
 * Keys listed in `keyOrder` are emitted first in that exact order; any
 * additional keys follow in ascending lexicographic order. Undefined values
 * are omitted so optional fields never produce `null` noise.
 */
export function serializeFrontmatter(
  data: YamlMapping,
  keyOrder?: readonly string[],
): string {
  const present = Object.keys(data).filter((key) => data[key] !== undefined);
  let ordered: string[];

  if (keyOrder && keyOrder.length > 0) {
    const known = keyOrder.filter((key) => present.includes(key));
    const rest = present.filter((key) => !keyOrder.includes(key)).sort();
    ordered = [...known, ...rest];
  } else {
    ordered = present;
  }

  const lines: string[] = [FRONTMATTER_FENCE];

  for (const key of ordered) {
    const value = data[key];
    if (value === undefined) continue;

    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
        continue;
      }
      lines.push(`${key}:`);
      for (const item of value) {
        lines.push(`  - ${serializeScalar(item)}`);
      }
      continue;
    }

    lines.push(`${key}: ${serializeScalar(value)}`);
  }

  lines.push(FRONTMATTER_FENCE);
  return `${lines.join('\n')}\n`;
}

function stripInlineComment(raw: string): string {
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === '#' && (i === 0 || raw[i - 1] === ' ')) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw;
}

function parseScalar(rawInput: string): YamlValue {
  const raw = stripInlineComment(rawInput).trim();
  if (raw.length === 0) return null;

  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      const decoded = JSON.parse(raw);
      return typeof decoded === 'string' ? decoded : String(decoded);
    } catch {
      return raw.slice(1, -1);
    }
  }

  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }

  if (raw === 'null' || raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;

  if (raw === '[]') return [];

  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim();
    if (inner.length === 0) return [];
    const items = splitFlowSequence(inner);
    return items.map((item) => {
      const parsed = parseScalar(item);
      return typeof parsed === 'string' ? parsed : String(parsed ?? '');
    });
  }

  if (NUMERIC_RE.test(raw)) {
    const num = Number(raw);
    if (Number.isFinite(num)) return num;
  }

  return raw;
}

function splitFlowSequence(inner: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;

  for (const ch of inner) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes && ch === ',') {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

/**
 * Parses an Obsidian note into its frontmatter mapping and Markdown body.
 * Notes without frontmatter return an empty mapping and the original text.
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const text = raw.replace(/\r\n/g, '\n');
  const lines = text.split('\n');

  if (lines[0]?.trim() !== FRONTMATTER_FENCE) {
    return { data: {}, body: text, hadFrontmatter: false };
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i]?.trim();
    if (trimmed === FRONTMATTER_FENCE) {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    return { data: {}, body: text, hadFrontmatter: false };
  }

  const data: Record<string, YamlValue> = {};
  let currentKey: string | null = null;
  let currentList: string[] | null = null;

  const flushList = (): void => {
    if (currentKey !== null && currentList !== null) {
      data[currentKey] = currentList;
    }
    currentList = null;
  };

  for (let i = 1; i < endIdx; i++) {
    const line = lines[i] ?? '';
    if (line.trim().length === 0) continue;
    if (line.trim().startsWith('#')) continue;

    const listMatch = /^\s*-\s+(.*)$/.exec(line);
    if (listMatch && currentKey !== null) {
      if (currentList === null) currentList = [];
      const item = parseScalar(listMatch[1] ?? '');
      currentList.push(item === null ? '' : String(item));
      continue;
    }

    if (/^\s*-\s*$/.test(line) && currentKey !== null) {
      if (currentList === null) currentList = [];
      currentList.push('');
      continue;
    }

    const entryMatch = /^([^:\s][^:]*):(?:\s(.*)|\s*)$/.exec(line);
    if (!entryMatch) continue;

    flushList();
    const key = (entryMatch[1] ?? '').trim();
    const rawValue = entryMatch[2];
    currentKey = key;

    if (rawValue === undefined || rawValue.trim().length === 0) {
      data[key] = null;
      continue;
    }

    const value = parseScalar(rawValue);
    data[key] = value;
  }

  flushList();

  const body = lines.slice(endIdx + 1).join('\n');
  return { data, body, hadFrontmatter: true };
}

/**
 * Convenience helpers for coercing loosely typed frontmatter values.
 */
export function asString(value: YamlValue | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

export function asNullableString(value: YamlValue | undefined): string | null {
  const str = asString(value);
  if (str === undefined) return null;
  const trimmed = str.trim();
  if (trimmed.length === 0 || trimmed === 'null') return null;
  return str;
}

export function asNumber(value: YamlValue | undefined, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function asBoolean(value: YamlValue | undefined, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

export function asStringArray(value: YamlValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).filter((item) => item.trim().length > 0);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === '[]') return [];
    return [value];
  }
  return [String(value)];
}
