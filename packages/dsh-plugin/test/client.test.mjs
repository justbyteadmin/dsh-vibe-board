import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The panel registers itself through the browser module-loader global. Importing
// it in Node captures the definition without rendering React, so the pure
// visibility and action helpers can be unit-tested directly.
let definition = null;
globalThis.window = globalThis.window ?? {};
globalThis.window.__ModuleLoader__ = { load(value) { definition = value; } };
const here = path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.resolve(here, '..', 'client.js')).href);
assert.ok(definition !== null, 'client.js must register its module definition');
const reactStub = {
  createElement: () => null,
  Fragment: 'Fragment',
  useCallback: (value) => value,
  useEffect: () => {},
  useMemo: (value) => value(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [value, () => {}],
};
const client = definition.factory((name) => {
  if (name === 'react') return reactStub;
  throw new Error('unexpected require ' + name);
});
const { filterSprintTickets, countHiddenCompletedTickets, sprintActionAvailability, buildProjectPayload } = client.__testing;

const tickets = [
  { ticketKey: 'A-1', sprintId: 'active' },
  { ticketKey: 'B-1', sprintId: 'completed' },
  { ticketKey: 'C-1', sprintId: 'archived' },
  { ticketKey: 'D-1', sprintId: null },
];
// The server omits completed/archived sprints when includeCompleted is off.
const listedWhenHidden = [{ id: 'active', status: 'active' }];
const listedWhenShown = [
  { id: 'active', status: 'active' },
  { id: 'completed', status: 'completed' },
  { id: 'archived', status: 'archived' },
];

assert.deepEqual(
  filterSprintTickets(tickets, listedWhenHidden, false, 'all').map((row) => row.ticketKey),
  ['A-1', 'D-1'],
  'unchecked Show completed sprints hides tickets of every closed sprint',
);
assert.deepEqual(
  filterSprintTickets(tickets, listedWhenShown, true, 'all').map((row) => row.ticketKey),
  ['A-1', 'B-1', 'C-1', 'D-1'],
);
assert.deepEqual(
  filterSprintTickets(tickets, listedWhenHidden, false, 'backlog').map((row) => row.ticketKey),
  ['D-1'],
);
assert.deepEqual(
  filterSprintTickets(tickets, listedWhenShown, true, 'archived').map((row) => row.ticketKey),
  ['C-1'],
);
assert.deepEqual(
  filterSprintTickets(tickets, listedWhenHidden, true, 'all').map((row) => row.ticketKey),
  ['A-1', 'B-1', 'C-1', 'D-1'],
  'a caller that passes a partial sprint list with showCompleted=true keeps every ticket',
);
assert.equal(countHiddenCompletedTickets(tickets, listedWhenHidden, false), 2);
assert.equal(countHiddenCompletedTickets(tickets, listedWhenHidden, true), 0);
assert.equal(countHiddenCompletedTickets(tickets, listedWhenShown, true), 0);

assert.deepEqual(sprintActionAvailability(undefined), { selected: false, selectable: false, hintKey: 'selectSprintHint' });
assert.deepEqual(sprintActionAvailability({ status: 'active' }), { selected: true, selectable: true, hintKey: null });
assert.deepEqual(sprintActionAvailability({ status: 'planned' }), { selected: true, selectable: true, hintKey: null });
assert.deepEqual(sprintActionAvailability({ status: 'completed' }), { selected: true, selectable: false, hintKey: 'sprintClosedHint' });
assert.deepEqual(sprintActionAvailability({ status: 'archived' }), { selected: true, selectable: false, hintKey: 'sprintClosedHint' });

assert.deepEqual(
  buildProjectPayload('create', { name: '  New Board  ' }, undefined),
  { ok: true, errorKey: null, payload: { action: 'create', name: 'New Board' } },
  'create trims the name and omits empty optional fields',
);
assert.deepEqual(
  buildProjectPayload('create', { name: 'New Board', key: ' NB ', repoPath: ' D:/repo ' }, undefined),
  { ok: true, errorKey: null, payload: { action: 'create', name: 'New Board', key: 'NB', repoPath: 'D:/repo' } },
);
assert.deepEqual(
  buildProjectPayload('create', { name: '   ' }, undefined),
  { ok: false, errorKey: 'projectNameRequired', payload: null },
);
assert.deepEqual(
  buildProjectPayload('rename', { name: 'Renamed' }, { key: 'VIBEBOAR', name: 'Vibe Board Public' }),
  { ok: true, errorKey: null, payload: { action: 'rename', project: 'VIBEBOAR', name: 'Renamed' } },
);
assert.deepEqual(
  buildProjectPayload('rename', { name: 'Vibe Board Public' }, { key: 'VIBEBOAR', name: 'Vibe Board Public' }),
  { ok: false, errorKey: 'projectNameUnchanged', payload: null },
);
assert.deepEqual(
  buildProjectPayload('rename', { name: 'Renamed' }, undefined),
  { ok: false, errorKey: 'renameUnavailable', payload: null },
);
console.log('CLIENT OK');
