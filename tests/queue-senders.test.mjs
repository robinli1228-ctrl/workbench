// Each queued message says who sent it: Home resolves the sender (the page only holds a window of the history) and the
// page draws "sender > recipient" with names cut to two Chinese characters or three letters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { RoleCalls } from '../src/role-calls.mjs';
import { queuedSenders } from '../src/queue-senders.mjs';
import { orderRoleQueue } from '../src/rooms.mjs';
import { workspaceState } from '../src/workspace-state.mjs';
import { shortName, queueRoute } from '../public/queue-route.js';

const P = 'p1', now = () => new Date().toISOString();
function env() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo' });
  for (const [id, name, runtime] of [['a', 'Supervisor', 'claude'], ['b', 'Backend', 'codex'], ['c', 'Tester', 'grok']])
    db.put('roles', { id, projectId: P, name, nodeId: 'w1', runtime, model: 'm', mode: 'workspace-write', enabled: true });
  const message = (id, rest) => db.put('roomMessages', { id, projectId: P, sender: 'human', senderName: 'Owner', text: id, taskIds: [], ...rest });
  const task = (id, roleId, rest = {}) => db.put('tasks', { id, projectId: P, origin: 'chat', roleId, roleSnapshot: db.get('roles', roleId), title: id, prompt: id, status: 'ready', contextPrepared: true, createdAt: now(), ...rest });
  const senders = () => Object.fromEntries(queuedSenders(db, db.list('tasks')).map(entry => [entry.id, entry.from]));
  return { db, message, task, senders };
}

test('the user, a guest, a timed reminder and the platform are told apart', () => {
  const e = env();
  e.message('m1'); e.task('mine', 'b', { sourceMessageId: 'm1' });
  e.message('m2', { guest: true, senderName: 'Mia' }); e.task('guest', 'b', { sourceMessageId: 'm2' });
  e.message('m3', { scheduledJobId: 'j1' }); e.task('timer', 'b', { sourceMessageId: 'm3', scheduledJobId: 'j1' });
  e.message('m4', { sender: 'system', kind: 'call_outcome', visibility: 'internal' }); e.task('notice', 'a', { sourceMessageId: 'm4' });
  e.task('alert', 'a', { sessionQueueAlert: { sessionId: 's', kinds: ['x'] } });
  e.task('unknown', 'a');
  assert.deepEqual(e.senders(), { mine: [{ kind: 'me' }], guest: [{ kind: 'guest', name: 'Mia' }], timer: [{ kind: 'reminder' }],
    notice: [{ kind: 'platform', notice: 'call_outcome' }], alert: [{ kind: 'platform' }], unknown: [] });
});

test('adopting the user\'s message as a request keeps the user as its sender', () => {
  const e = env();
  e.message('m1', { taskIds: ['mine'] }); e.task('mine', 'b', { sourceMessageId: 'm1' });
  new RoleCalls(e.db).adoptTask('mine');
  assert.ok(e.db.get('tasks', 'mine').requestId);
  assert.deepEqual(e.senders().mine, [{ kind: 'me' }]);
});

test('work handed over by a role names that role, also after it moved to another recipient', () => {
  const e = env();
  e.message('m1');
  e.db.put('runs', { id: 'r1', projectId: P, roleId: 'a', roleSnapshot: e.db.get('roles', 'a'), nodeId: 'w1', status: 'succeeded' });
  const request = (id, rest) => e.db.put('coordinationRequests', { id, projectId: P, targetRoleId: 'b', targetSnapshot: e.db.get('roles', 'b'), kind: 'direct', status: 'queued', createdAt: now(), ...rest });
  request('top', { targetRoleId: 'a', targetSnapshot: e.db.get('roles', 'a') });
  request('q1', { parentRequestId: 'top', sourceRunId: 'r1' }); e.task('handed', 'b', { requestId: 'q1', sourceMessageId: 'm1' });
  request('q2', { reassignedFrom: 'q1' }); e.task('moved', 'c', { requestId: 'q2', sourceMessageId: 'm1' });
  request('q3', { parentRequestId: 'top' }); e.task('stage', 'c', { requestId: 'q3', sourceMessageId: 'm1' });
  request('q4', { reassignedFrom: 'q4' }); e.task('loop', 'c', { requestId: 'q4', sourceMessageId: 'm1' });
  const lead = [{ kind: 'role', id: 'a', name: 'Supervisor', runtime: 'claude' }];
  assert.deepEqual(e.senders(), { handed: lead, moved: lead, stage: lead, loop: [{ kind: 'me' }] });
  e.db.put('roles', { ...e.db.get('roles', 'a'), name: 'Lead' });
  assert.equal(e.senders().handed[0].name, 'Lead', 'a renamed role shows its current name');
});

test('work handed out in a chain a timer began names the role, and takes its turn in arrival order; only the timer\'s own message is a reminder', () => {
  const e = env(), calls = new RoleCalls(e.db);
  e.message('m1', { scheduledJobId: 'j1', taskIds: ['timer'] }); e.task('timer', 'a', { sourceMessageId: 'm1', scheduledJobId: 'j1' });
  calls.adoptTask('timer');
  assert.deepEqual(e.senders().timer, [{ kind: 'reminder' }], 'Home gives every queued message a request; a timer stays a timer');
  const { requestId } = e.db.get('tasks', 'timer');
  e.db.put('runs', { id: 'r1', projectId: P, roleId: 'a', roleSnapshot: e.db.get('roles', 'a'), nodeId: 'w1', status: 'running', taskId: 'timer', requestId });
  e.db.put('tasks', { ...e.db.get('tasks', 'timer'), status: 'in_progress', currentRunId: 'r1' });
  e.db.put('workspaces', { id: `${P}:w1`, projectId: P, nodeId: 'w1', localRoot: '/xxxxx' });
  const request = calls.create({ id: 'q1', projectId: P, parentRequestId: requestId, sourceRunId: 'r1', targetRoleId: 'b', kind: 'direct', summary: 'check it' });
  assert.equal(request.scheduledJobId, 'j1', 'the chain still knows which timer began it');
  e.task('handed', 'b', { requestId: 'q1', scheduledJobId: request.scheduledJobId, createdAt: '2026-12-31T05:00:00.000Z' });
  assert.deepEqual(e.senders().handed, [{ kind: 'role', id: 'a', name: 'Supervisor', runtime: 'claude' }]);
  e.message('m2', { scheduledJobId: 'j2' }); e.task('early', 'b', { sourceMessageId: 'm2', scheduledJobId: 'j2', createdAt: '2026-12-31T04:00:00.000Z' });
  calls.adoptTask('early');
  e.message('m3'); e.task('mine', 'b', { sourceMessageId: 'm3', createdAt: '2026-12-31T06:00:00.000Z' });
  assert.deepEqual(orderRoleQueue(['mine', 'early', 'handed'].map(id => e.db.get('tasks', id))).map(t => t.id), ['handed', 'mine', 'early'],
    'handed out work queues like any other; a reminder still lets it go first');
  // A reminder moved to another role before it started keeps its origin.
  e.db.put('coordinationRequests', { id: 'moved', projectId: P, targetRoleId: 'c', targetSnapshot: e.db.get('roles', 'c'), kind: 'direct', status: 'queued', reassignedFrom: e.db.get('tasks', 'early').requestId, createdAt: now() });
  e.task('moved', 'c', { requestId: 'moved', sourceMessageId: 'm2', scheduledJobId: 'j2' });
  assert.deepEqual(e.senders().moved, [{ kind: 'reminder' }]);
});

test('a wake comes from the roles whose results it carries, or from the platform when it reports a stop', () => {
  const e = env();
  const request = (id, rest) => e.db.put('coordinationRequests', { id, projectId: P, targetRoleId: 'a', targetSnapshot: e.db.get('roles', 'a'), kind: 'direct', status: 'succeeded', createdAt: now(), ...rest });
  request('c1', { targetRoleId: 'b', targetSnapshot: e.db.get('roles', 'b') });
  request('c2', { targetRoleId: 'c', targetSnapshot: e.db.get('roles', 'c') });
  request('c3', { targetRoleId: 'b', targetSnapshot: e.db.get('roles', 'b') });
  request('wait', { waitRequestIds: ['c1', 'c2', 'c3'] });
  request('w1', { kind: 'continuation', continuationOf: 'wait', wakeReason: 'results' }); e.task('wake', 'a', { requestId: 'w1' });
  request('w2', { kind: 'continuation', continuationOf: 'wait', wakeReason: 'timeout' }); e.task('late', 'a', { requestId: 'w2' });
  assert.deepEqual(e.senders().wake.map(x => x.name), ['Backend', 'Tester']);
  assert.deepEqual(e.senders().late, [{ kind: 'platform' }]);
});

test('only messages still in the queue are resolved, and each chat gets its own', () => {
  const e = env();
  e.message('m1');
  e.task('waiting', 'b', { sourceMessageId: 'm1' });
  e.task('started', 'b', { sourceMessageId: 'm1', currentRunId: 'r9', status: 'in_progress' });
  e.task('steering', 'b', { sourceMessageId: 'm1', currentRunId: 'r9', status: 'in_progress', steering: { id: 's' } });
  e.task('done', 'b', { sourceMessageId: 'm1', status: 'done' });
  e.task('other', 'b', { sourceMessageId: 'm1', conversationId: 'chat2' });
  assert.deepEqual(Object.keys(e.senders()), ['waiting', 'steering', 'other']);
  const snapshot = { projects: [{ id: P }], runs: [], tasks: e.db.list('tasks'), queuedSenders: queuedSenders(e.db, e.db.list('tasks')) };
  assert.deepEqual(workspaceState(snapshot, P, P).state.queuedSenders.map(x => x.id), ['waiting', 'steering']);
});

test('a short name is two Chinese characters or three letters', () => {
  const names = { '\u540e\u7aef\u5de5\u7a0b\u5e08': '\u540e\u7aef', 'Reviewer': 'Rev', '\u6211': '\u6211', 'QA': 'QA', 'A\u540e\u7aef': 'A\u540e', '\u540e\u7aefA': '\u540e\u7aef', 'T2 \u6d4b\u8bd5': 'T2', '  Ops ': 'Ops', '': '' };
  for (const [name, short] of Object.entries(names)) assert.equal(shortName(name), short, name);
});

test('the capsule shows both sides, with full names on hover', () => {
  const nodes = [];
  class El {
    constructor(cls = '', text = '') { this.className = cls; this.textContent = text; this.children = []; this.dataset = {}; this.attrs = {}; this.style = {}; nodes.push(this); }
    append(...kids) { this.children.push(...kids); } setAttribute(k, v) { this.attrs[k] = v; } removeAttribute(k) { delete this.attrs[k]; if (k === 'title') delete this.title; }
    querySelector() { return new El(); } set innerHTML(v) { this.html = v; }
    all(cls) { return this.children.flatMap(c => [...(String(c.className).split(' ').includes(cls) ? [c] : []), ...(c.all?.(cls) || [])]); }
  }
  const before = globalThis.document; globalThis.document = { createElement: () => new El(), createRange: () => ({ createContextualFragment: () => new El() }) };
  try {
    const create = (tag, cls, text) => new El(cls, text), role = (name, runtime) => ({ kind: 'role', name, runtime });
    const one = queueRoute(create, [role('Reviewer', 'claude')], [role('Backend', 'codex')]);
    assert.deepEqual(one.all('queue-route-name').map(n => n.textContent), ['Rev', 'Bac']);
    assert.equal(one.dataset.from, 'claude'); assert.equal(one.title, 'Reviewer to Backend'); assert.equal(one.attrs['aria-label'], one.title);
    const many = queueRoute(create, ['One', 'Two', 'Three', 'Four'].map(n => role(n, 'grok')), [role('Backend', 'codex')]);
    assert.equal(many.all('queue-face').length, 3); assert.equal(many.all('queue-route-name')[0].textContent, '+2'); assert.equal(many.dataset.from, 'several');
    const old = queueRoute(create, [], [role('Backend', 'codex')]);
    assert.equal(old.all('queue-route-from').length, 0, 'without a known sender only the recipient is shown'); assert.equal(old.title, 'Backend');
    assert.equal(queueRoute(create, [{ kind: 'me' }], [role('Backend', 'codex')]).dataset.from, 'me');
  } finally { globalThis.document = before; }
});
