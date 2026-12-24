// What a turn sends to other roles belongs to that turn's own card, and the card sits below the replies it got while it
// was going: Home keeps the place and lists the calls, the page folds them to one line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { placeEarlierTurns, turnCalls } from '../src/turn-calls.mjs';
import { firstLine, turnCallsByRun } from '../public/turn-calls.js';

const P = 'p1', at = minute => `2026-10-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
function env() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo' });
  for (const [id, name, runtime] of [['g', 'GPT', 'codex'], ['o', 'Opus', 'claude'], ['k', 'Grok', 'grok']]) db.put('roles', { id, projectId: P, name, runtime, nodeId: 'w1', enabled: true });
  const rooms = new Rooms(db); rooms.touch = () => {};
  const run = (id, roleId, minute, rest = {}) => db.put('runs', { id, projectId: P, taskId: `t-${id}`, roleId, roleSnapshot: db.get('roles', roleId), status: 'running', lastSeq: 0, createdAt: at(minute), startedAt: at(minute), ...rest });
  const human = (id, minute, rest = {}) => db.put('roomMessages', { id, projectId: P, sender: 'human', text: id, taskIds: [], createdAt: at(minute), ...rest });
  const call = (id, runId, minute, to, rest = {}) => {
    const requestIds = to.map(role => `${id}-${role}`);
    to.forEach((role, i) => db.put('coordinationRequests', { id: requestIds[i], projectId: P, sourceRunId: runId, targetRoleId: role, targetSnapshot: db.get('roles', role), status: 'running', callMessageId: `call:${id}`, createdAt: at(minute) }));
    return db.put('roomMessages', { id: `call:${id}`, projectId: P, sender: 'agent', senderName: 'GPT', roleId: 'g', kind: 'handoff', runId, requestIds, taskIds: [], text: `text ${id}`,
      handoff: { kind: 'direct', toRoles: to.map(role => ({ id: role, name: db.get('roles', role).name })), summary: `text ${id}` }, createdAt: at(minute), ...rest });
  };
  const answer = (requestId, runId) => db.put('coordinationRequests', { ...db.get('coordinationRequests', requestId), currentRunId: runId });
  // The reply is written at a fixed minute instead of the clock's, through the same code that publishes it.
  const finish = (runId, minute, patch = {}) => {
    const RealDate = Date; globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [at(minute)])); } };
    try { rooms.complete(db.put('runs', { ...db.get('runs', runId), status: 'succeeded', result: `reply ${runId}`, finishedAt: at(minute), ...patch })); } finally { globalThis.Date = RealDate; }
    return db.get('roomMessages', `result-${runId}`);
  };
  const order = cursor => rooms.chatPage(P, P, cursor || {}).messages.filter(m => m.kind !== 'handoff').map(m => m.id);
  return { db, rooms, run, human, call, answer, finish, order };
}

test('the caller\'s reply sits below the reply of the role it called, and below nothing sent later', () => {
  const e = env();
  e.human('ask', 0); e.run('r1', 'g', 1); e.call('c1', 'r1', 2, ['o']);
  e.run('r2', 'o', 3); e.answer('c1-o', 'r2');
  assert.equal(e.rooms.chatPage(P, P, {}).calls.r1.replyAt, undefined, 'nobody answered yet');
  e.finish('r2', 10);
  assert.equal(e.rooms.chatPage(P, P, {}).calls.r1.replyAt, at(10), 'the running card already moves to its final place');
  e.human('later', 12);
  assert.equal(e.finish('r1', 15).orderAt, at(10));
  assert.deepEqual(e.order(), ['ask', 'result-r2', 'result-r1', 'later']);
  assert.deepEqual(e.rooms.messages(P).messages.filter(m => m.kind !== 'handoff').map(m => m.id), e.order(), 'both history reads agree');
});

test('a reply that comes after the caller finished moves nothing', () => {
  const e = env();
  e.run('r1', 'g', 1); e.call('c1', 'r1', 2, ['o']); e.run('r2', 'o', 3); e.answer('c1-o', 'r2');
  assert.equal(e.finish('r1', 5).orderAt, at(1));
  e.finish('r2', 9);
  assert.deepEqual(e.order(), ['result-r1', 'result-r2']);
  assert.equal(e.finish('r2', 9).orderAt, undefined, 'a turn that called nobody has no place of its own');
});

test('a called role that waited for others answers through its continuation', () => {
  const e = env();
  e.run('r1', 'g', 1); e.call('c1', 'r1', 2, ['o']); e.run('r2', 'o', 3, { handoffWait: { requestId: 'c1-o' } }); e.answer('c1-o', 'r2');
  e.finish('r2', 4);
  assert.equal(e.db.get('roomMessages', 'result-r2') ?? null, null, 'the waiting turn says nothing');
  e.db.put('coordinationRequests', { ...e.db.get('coordinationRequests', 'c1-o'), continuationRequestId: 'next' });
  e.db.put('coordinationRequests', { id: 'next', projectId: P, kind: 'continuation', continuationOf: 'c1-o', targetRoleId: 'o', currentRunId: 'r3' });
  e.run('r3', 'o', 8); e.finish('r3', 9);
  assert.equal(e.finish('r1', 11).orderAt, at(9));
});

test('the page gets every call of a turn with its recipients, even those outside the 50 messages', () => {
  const e = env();
  e.run('r1', 'g', 1); e.call('c1', 'r1', 2, ['o', 'k']); e.call('hidden', 'r1', 2, ['o'], { visibility: 'internal' });
  for (let i = 0; i < 60; i++) e.human(`h${String(i).padStart(2, '0')}`, 3);
  e.call('c2', 'r1', 4, ['k']);
  const live = e.rooms.chatPage(P, P, {});
  assert.ok(!live.messages.some(m => m.id === 'call:c1'));
  assert.deepEqual(live.calls.r1.items, [
    { id: 'call:c1', text: 'text c1', createdAt: at(2), to: [{ id: 'o', name: 'Opus', runtime: 'claude' }, { id: 'k', name: 'Grok', runtime: 'grok' }] },
    { id: 'call:c2', text: 'text c2', createdAt: at(4), to: [{ id: 'k', name: 'Grok', runtime: 'grok' }] }]);
  // The icon is the CLI the work went to, whatever the role runs on now.
  e.db.put('roles', { ...e.db.get('roles', 'k'), runtime: 'codex' });
  assert.equal(turnCalls(e.db, 'r1').items[1].to[0].runtime, 'grok');
  e.finish('r1', 5);
  assert.equal(e.rooms.chatPage(P, P, {}).calls.r1.replied, true);
  // A jump to a call opens the page that holds the card it is drawn in.
  const page = e.rooms.chatPage(P, P, { through: 'call:c2' });
  assert.equal(page.messages.at(-1).id, 'result-r1');
});

test('a page holds 50 cards; the calls drawn in them come along without counting, and carry their text once', () => {
  const e = env();
  for (let i = 0; i < 60; i++) e.human(`h${String(i).padStart(2, '0')}`, 1);
  e.run('r1', 'g', 2); for (let i = 0; i < 30; i++) e.call(`c${i}`, 'r1', 3, ['o']);
  e.finish('r1', 4); e.human('last', 5);
  const page = e.rooms.chatPage(P, P, {}), cards = page.messages.filter(m => m.kind !== 'handoff');
  assert.equal(cards.length, 50); assert.equal(cards[0].id, 'h12'); assert.equal(page.hasMore, true);
  assert.equal(page.messages.length, 80); assert.equal(page.calls.r1.items.length, 30);
  assert.equal(JSON.stringify(page).split('text c7"').length - 1, 1, 'the text is sent once');
  const older = e.rooms.chatPage(P, P, { before: page.nextBefore });
  assert.deepEqual([older.messages.length, older.messages.at(-1).id, older.hasMore], [12, 'h11', false]);
  const newer = e.rooms.chatPage(P, P, { after: 'h09' });
  assert.equal(newer.messages.filter(m => m.kind !== 'handoff').length, 50); assert.equal(newer.nextAfter, 'h59');
});

test('a correction added to a running turn and a call moved to another role are answered too', () => {
  const e = env();
  e.run('r1', 'g', 1); e.run('r2', 'o', 1); e.call('fix', 'r1', 2, ['o']);
  e.db.put('coordinationRequests', { ...e.db.get('coordinationRequests', 'fix-o'), status: 'completed', mergedIntoRunId: 'r2' });
  e.finish('r2', 5); assert.equal(e.rooms.chatPage(P, P, {}).calls.r1.replyAt, at(5));
  e.call('moved', 'r1', 6, ['o']);
  e.db.put('coordinationRequests', { ...e.db.get('coordinationRequests', 'moved-o'), status: 'cancelled', reassignedTo: 'next' });
  e.db.put('coordinationRequests', { id: 'next', projectId: P, targetRoleId: 'k', reassignedFrom: 'moved-o', currentRunId: 'r3' });
  e.run('r3', 'k', 7); e.finish('r3', 9);
  assert.equal(e.finish('r1', 10).orderAt, at(9));
});

test('a turn that only handed work off keeps the place its running card had', () => {
  const e = env();
  e.run('r1', 'g', 1, { handoffWait: { requestId: 'x' } }); e.call('c1', 'r1', 2, ['o']); e.call('c2', 'r1', 2, ['k']);
  e.run('r2', 'o', 3); e.answer('c1-o', 'r2'); e.finish('r2', 4); e.finish('r1', 6);
  e.run('r3', 'k', 3); e.answer('c2-k', 'r3'); e.finish('r3', 8);
  assert.equal(e.db.get('roomMessages', 'result-r1') ?? null, null);
  const sent = e.rooms.chatPage(P, P, {}).calls.r1;
  assert.equal(sent.replied, undefined);
  assert.equal(sent.replyAt, at(4), 'the reply that came after the turn ended does not move it');
});

test('replies written before this get their place once, by what had been answered then', () => {
  const e = env();
  const old = (id, runId, minute) => e.db.put('roomMessages', { id: `result-${runId}`, projectId: P, sender: 'agent', senderName: id, roleId: id, runId, text: runId, taskIds: [], createdAt: at(minute) });
  e.human('ask', 0); e.run('r1', 'g', 1); e.call('c1', 'r1', 2, ['o']); e.call('c2', 'r1', 2, ['k']);
  e.run('r2', 'o', 3); e.answer('c1-o', 'r2'); old('o', 'r2', 6); e.run('r3', 'k', 3); e.answer('c2-k', 'r3'); old('g', 'r1', 8); old('k', 'r3', 12);
  assert.deepEqual(e.order(), ['ask', 'result-r1', 'result-r2', 'result-r3']);
  placeEarlierTurns(e.db);
  assert.equal(e.db.get('roomMessages', 'result-r1').orderAt, at(6));
  assert.equal(e.db.get('roomMessages', 'result-r1').createdAt, at(8));
  assert.equal(e.db.get('roomMessages', 'result-r2').orderAt, undefined);
  assert.deepEqual(e.order(), ['ask', 'result-r2', 'result-r3', 'result-r1']);
  assert.deepEqual(e.db.unplacedTurnReplies(), [], 'nothing is left for the next start');
});

test('the folded line is the first line with words, without Markdown marks', () => {
  assert.equal(firstLine('Goal: check `some_file_name` first'), 'Goal: check some_file_name first');
  assert.equal(firstLine('\n\n## **Goal:** ship it\nInput: x'), 'Goal: ship it…');
  assert.equal(firstLine('1. [Plan](docs/plan.md) with care\n'), 'Plan with care');
  assert.equal(firstLine('- run `mcp__github__create_pr` on __init__.py'), 'run mcp__github__create_pr on __init__.py');
  assert.equal(firstLine('```js\nconst a=1\n```'), 'const a=1');
  assert.equal(firstLine('2 * 3 * 4 is 24'), '2 * 3 * 4 is 24');
  assert.equal(firstLine(''), '');
});

test('without Home\'s list the calls in the loaded messages are grouped by their turn', () => {
  const call = (id, runId, rest = {}) => ({ id, runId, sender: 'agent', kind: 'handoff', text: id, createdAt: at(1), handoff: { toRole: 'Opus', toRoleId: 'o' }, ...rest });
  const turns = turnCallsByRun([call('a', 'r1'), call('b', 'r2'), call('c', 'r1'), call('d', null), { id: 'e', runId: 'r1', sender: 'agent' }], { r2: { items: [{ id: 'b' }], replied: true } });
  assert.deepEqual([...turns].map(([id, sent]) => [id, sent.items.map(item => item.id)]), [['r2', ['b']], ['r1', ['a', 'c']]]);
  assert.deepEqual(turns.get('r1').items[0].to, [{ id: 'o', name: 'Opus' }]);
});
