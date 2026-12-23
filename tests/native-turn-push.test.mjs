// The Sessions page is told when a session's reply moves on, and reads only the turns written since its last read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { mergeTurns } from '../public/state-data.js';

const SID = '00000000-1111-4222-8333-444444444444', OTHER = '00000000-1111-4222-8333-555555555555', KEY = `n1/claude/${SID}`;
function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-turn-push-')), db = new Store(join(dir, 'home.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const told = [], start = () => new NativeTurnsHome({ db, send() {}, online: () => true, change: () => told.push('change'), output: key => told.push(key), assertIdle() {} });
  const turns = start(); let n = 0;
  const send = (sessionId = SID) => turns.create('n1', { id: 'n1', capabilities: { nativeTurns: 3 } }, { runtime: 'claude', sessionId, clientTurnId: `client-${String(++n).padStart(6, '0')}`, text: `message ${n}` });
  const event = (id, event) => turns.receive('n1', { type: 'native_turn_event', id, event });
  return { db, told, start, turns, send, event, read: since => turns.read('n1', 'claude', SID, since) };
}

test('steps of a reply are announced for their session only; status changes also refresh the other pages', t => {
  const { told, send, event } = home(t), turn = send();
  told.length = 0; event(turn.id, { kind: 'status', status: 'running' });
  assert.deepEqual([...told].sort(), ['change', KEY]);
  for (const step of [{ kind: 'text', text: 'Hel' }, { kind: 'tool', text: 'shell', item: { id: 'a', name: 'shell', status: 'inProgress' } }, { kind: 'context_usage', sample: { usedTokens: 1 } }]) {
    told.length = 0; event(turn.id, step); assert.deepEqual(told, [KEY], step.kind);
  }
  told.length = 0; event(turn.id, { kind: 'status', status: 'succeeded' }); assert.ok(told.includes('change') && told.includes(KEY));
  told.length = 0; event(turn.id, { kind: 'text', text: 'late' }); assert.deepEqual(told, [], 'an ended turn does not move on');
});

test('a read with a cursor brings the turns written since and the order of all', t => {
  const { send, event, read } = home(t), done = [];
  for (let i = 0; i < 3; i++) { const turn = send(); event(turn.id, { kind: 'status', status: 'running' }); event(turn.id, { kind: 'message', text: `reply ${i}` }); event(turn.id, { kind: 'status', status: 'succeeded' }); done.push(turn.id); }
  const full = read(); assert.equal(full.order, undefined); assert.deepEqual(full.items.map(x => x.id), done);
  const idle = read(full.cursor); assert.deepEqual(idle.items, []); assert.deepEqual(idle.order, done);
  const running = send(), other = send(OTHER); event(running.id, { kind: 'text', text: 'Hel' }); event(other.id, { kind: 'text', text: 'elsewhere' });
  const next = read(full.cursor); assert.deepEqual(next.items.map(x => x.id), [running.id], 'not the other session, not the finished ones');
  assert.deepEqual(next.order, [...done, running.id]); assert.equal(next.items[0].text, 'Hel');
  const page = mergeTurns(full.items, next); assert.deepEqual(page, read().items, 'the page ends up with what a full read gives');
  event(running.id, { kind: 'text', text: 'lo' }); assert.equal(read(next.cursor).items[0].text, 'Hello');
  assert.strictEqual(mergeTurns(page, read(next.cursor))[0], full.items[0], 'unchanged turns are kept as they are');
});

test('an unknown cursor, a restarted Home or a turn the page does not know leads to a full read', t => {
  const { send, start, read } = home(t); send(); const { cursor, items } = read();
  for (const bad of ['', 'x', '123', `${cursor}9`, cursor.replace(/\d+$/, '-1'), cursor.replace(/\d+$/, '1.5')]) assert.equal(read(bad).order, undefined, bad);
  assert.equal(start().read('n1', 'claude', SID, cursor).order, undefined, 'another Home process');
  assert.equal(mergeTurns([], { items: [], order: [items[0].id] }), null);
  assert.deepEqual(mergeTurns(items, { items }), items); assert.deepEqual(mergeTurns(items, {}), []);
});

test('the list still holds the newest fifty turns, and a turn that fell out of it leaves the page too', t => {
  const { db, read } = home(t);
  for (let i = 0; i < 51; i++) db.put('nativeTurns', { id: `t${i}`, nodeId: 'n1', runtime: 'claude', sessionId: SID, status: 'succeeded', createdAt: new Date(i * 1000).toISOString() });
  const full = read(); assert.equal(full.items.length, 50); assert.equal(full.items[0].id, 't1');
  db.put('nativeTurns', { id: 't51', nodeId: 'n1', runtime: 'claude', sessionId: SID, status: 'running', createdAt: new Date().toISOString() });
  const next = read(full.cursor); assert.deepEqual(next.items.map(x => x.id), ['t51']);
  assert.deepEqual(mergeTurns(full.items, next).map(x => x.id), read().items.map(x => x.id));
});
