import assert from 'node:assert/strict';
import { pathKey } from '../index.js';

// DSHVIBEB-2.T4: pathKey is the portable comparison key for Pull workspace
// paths. Backslashes become forward slashes, trailing slashes are stripped,
// and the result is lowercased only on win32 (Windows path comparison is
// case-insensitive there). The platform is injected so both matching modes
// can be exercised on any host.

// --- separator normalization ---
assert.equal(pathKey('D:\\GitHub\\dsh-vibe-board', 'linux'), 'D:/GitHub/dsh-vibe-board');
assert.equal(pathKey('D:/GitHub/dsh-vibe-board', 'linux'), 'D:/GitHub/dsh-vibe-board');
assert.equal(pathKey('D:\\GitHub/dsh-vibe-board\\repo', 'darwin'), 'D:/GitHub/dsh-vibe-board/repo');

// --- trailing-slash stripping ---
assert.equal(pathKey('/home/tester/vault/', 'linux'), '/home/tester/vault');
assert.equal(pathKey('/home/tester/vault///', 'win32'), '/home/tester/vault');
assert.equal(pathKey('C:\\demo\\ticketboard\\', 'win32'), 'c:/demo/ticketboard');

// --- POSIX matching is case-sensitive ---
assert.notEqual(pathKey('/Vault', 'linux'), pathKey('/vault', 'linux'));
assert.notEqual(pathKey('C:\\Demo\\Vault', 'linux'), pathKey('C:\\demo\\vault', 'linux'));
assert.equal(pathKey('/Users/TestersVault', 'linux'), '/Users/TestersVault');

// --- win32 matching is case-insensitive ---
assert.equal(pathKey('C:\\Demo\\Ticketboard', 'win32'), 'c:/demo/ticketboard');
assert.equal(pathKey('C:\\demo\\ticketboard', 'win32'), pathKey('c:/DEMO/TICKETBOARD/', 'win32'));

// A registered workspace path and a user reference that differ only in
// separator, trailing slash, and casing must match on win32 and not on POSIX.
const workspacePath = 'C:\\demo\\ticketboard';
const reference = 'c:/demo/ticketboard/';
assert.equal(pathKey(workspacePath, 'win32'), pathKey(reference, 'win32'), 'win32 keys must match across separator, trailing slash, and casing');
assert.notEqual(pathKey(workspacePath, 'linux'), pathKey(reference, 'linux'), 'POSIX keys must stay case-sensitive');

// --- defaults and empty input ---
assert.equal(pathKey('Ab\\Cd'), pathKey('Ab\\Cd', process.platform));
assert.equal(pathKey(''), '');
assert.equal(pathKey(undefined, 'win32'), '');
assert.equal(pathKey(null, 'linux'), '');

console.log('PATH_KEY OK');
