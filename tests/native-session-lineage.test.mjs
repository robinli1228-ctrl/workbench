// A session opened from elsewhere on the page comes with its older history: the role's other sessions in that chat, or the
// other parts of its conversation; nothing else of the device joins the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionLineage } from '../public/native-session-groups.js';

const role = (id, roleId, day, conversationId = 'p') => ({ id, sessionId: id, nodeId: 'n', runtime: 'claude', origin: 'managed', createdAt: `2026-12-${day}T00:00:00Z`, roleBinding: { projectId: 'p', conversationId, roleId, createdAt: `2026-12-${day}T00:00:00Z`, generation: 0 } });
const ids = rows => rows.map(row => row.sessionId || row.id).sort();

test('a role\'s session brings the role\'s other sessions in that chat, whichever of them is named', () => {
  const rows = [role('r1', 'dev', '01'), role('r2', 'dev', '02'), role('r3', 'dev', '03'), role('other', 'tester', '02'), role('elsewhere', 'dev', '02', 'second-chat')];
  assert.deepEqual(ids(sessionLineage(rows, 'r3')), ['r1', 'r2', 'r3']); assert.deepEqual(ids(sessionLineage(rows, 'r1')), ['r1', 'r2', 'r3']);
  assert.deepEqual(sessionLineage(rows, 'unknown'), []); assert.deepEqual(sessionLineage([], 'r1'), []);
});

test('a session of its own comes alone', () => {
  const taken = { id: 't1', nodeId: 'n', runtime: 'codex', origin: 'takeover', createdAt: '2026-12-01T00:00:00Z' }, own = { id: 'entry', entryId: 'entry', sessionId: 's1', nodeId: 'n', runtime: 'codex', origin: 'dialog', createdAt: '2026-12-02T00:00:00Z' };
  assert.deepEqual(sessionLineage([taken, own], 't1'), [taken]); assert.deepEqual(sessionLineage([taken, own], 's1'), [own]);
});
