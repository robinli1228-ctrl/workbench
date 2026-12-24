// The left lists mark a chat or session whose work ended while it was not open; only this browser remembers it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createUnreadMarks, sessionRow } from '../public/unread-marks.js';

const session = { nodeId: 'n1', runtime: 'claude', sessionId: 's1' }, on = [{ id: 'n1', online: true }], off = [{ id: 'n1', online: false }];
const run = (id, chat) => ({ id: `run:${id}`, conversationIds: [chat], nodeId: 'n1', runtime: 'codex', sessionId: `role-${id}` });
const turn = { id: 'native:t1', conversationIds: ['chat-of-role'], ...session };
function storage() { const items = new Map(); return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }; }

test('what ran before and runs no more is marked until it is opened', () => {
  const store = storage(), marks = createUnreadMarks(() => store);
  marks.update([], on); marks.update([run(1, 'a'), run(2, 'a'), turn], on);
  assert.equal(marks.has('a'), false);
  marks.update([run(2, 'a')], on);
  assert.equal(marks.has('a'), false, 'another role still works in the chat');
  assert.equal(marks.has(sessionRow(session)), true); assert.equal(marks.has('chat-of-role'), false, 'a turn of the Sessions page is news in its session only');
  marks.update([], on);
  assert.equal(marks.has('a'), true); assert.equal(marks.has(sessionRow({ ...session, sessionId: 'role-1' })), false, 'a run is news in its chat only');
  marks.opened('a'); assert.equal(marks.has('a'), false);
  marks.update([], on); assert.equal(marks.has('a'), false);
  marks.update([turn], on); assert.equal(marks.has(sessionRow(session)), false, 'running again');
});

test('marks outlive a reload, and work that ended while the page was closed is marked', () => {
  const store = storage(); createUnreadMarks(() => store).update([run(1, 'a'), run(2, 'b')], on);
  const reloaded = createUnreadMarks(() => store); reloaded.update([run(2, 'b')], on);
  assert.deepEqual(['a', 'b'].map(reloaded.has), [true, false]);
  const again = createUnreadMarks(() => store); again.update([run(2, 'b')], on); assert.equal(again.has('a'), true);
});

test('a device that went offline has not finished, and the page works without storage', () => {
  const marks = createUnreadMarks(() => { throw new Error('blocked'); });
  marks.update([run(1, 'a')], on); marks.update([], off); assert.equal(marks.has('a'), false);
  marks.update([], on); assert.equal(marks.has('a'), true);
});
