// Phone notifications through the person's own push server: the install script's code is kept on Home (tokens never reach the
// page), only what arrives after the code was pasted is sent, one notification per answer / reply / failure, never for a chat
// being watched, and the newest per chat replaces the older one on the phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { PushNotifications, parsePushCode, plainLine } from '../src/push-notifications.mjs';
import { placeFromLink } from '../public/last-place.js';

const P = 'p1', SEND = `tk_${'a'.repeat(29)}`, READ = `tk_${'b'.repeat(29)}`;
const code = (data = {}) => `wbpush:${Buffer.from(JSON.stringify({ url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: SEND, read: READ, ...data })).toString('base64url')}`;

function env({ ok = true } = {}) {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'Demo' });
  db.put('groupConversations', { id: 'c2', projectId: P, title: 'Release' });
  const sent = [], scheduled = [], errors = [];
  let now = new Date('2026-12-02T10:00:00Z');
  const fetch = async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return { ok, status: ok ? 200 : 503 }; };
  const push = new PushNotifications({ db, fetch, now: () => now, schedule: (fn, ms) => { scheduled.push(ms); return null; }, log: { error: (...a) => errors.push(a.join(' ')) } });
  const message = (id, data) => db.put('roomMessages', { id, projectId: P, conversationId: P, taskIds: [], createdAt: now.toISOString(), ...data });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { db, push, sent, scheduled, errors, message, flush, tick: ms => { now = new Date(now.getTime() + ms); } };
}

test('the install script code is checked; Home keeps the tokens and shows only the address', () => {
  const e = env();
  assert.deepEqual(parsePushCode(code()), { url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: SEND, read: READ });
  for (const bad of ['', 'wbpush:xx', code({ url: 'http://relay.example.com/wb-push' }), code({ send: 'tk_short' }), code({ topic: 'a b' }), code({ url: 'https://u:p@relay.example.com' })])
    assert.throws(() => parsePushCode(bad), /code|配置码/);
  const view = e.push.configure({ code: code() });
  assert.deepEqual(view, { configured: true, url: 'https://relay.example.com/wb-push', events: { answer: true, reply: true, failure: true } });
  assert.doesNotMatch(JSON.stringify(view), /tk_/);
  assert.deepEqual(e.push.subscription(), { url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', token: READ });
  assert.deepEqual(e.push.configure({ events: { reply: false } }).events, { answer: true, reply: false, failure: true });
  assert.equal(e.push.configure({ code: '' }).configured, false);
  assert.throws(() => e.push.subscription(), /not set up|还没设置/);
  assert.throws(() => e.push.configure({ events: { everything: true } }), /setting|设置/);
});

test('history is never sent; replies, questions and failures that arrive afterwards are, each once', async () => {
  const e = env();
  e.message('old', { sender: 'agent', senderName: 'Builder', text: 'done before' });
  e.push.configure({ code: code() });
  assert.equal(e.push.scan(), 0);
  e.db.put('runs', { id: 'r1', projectId: P, conversationId: P, roleId: 'b', roleSnapshot: { name: 'Builder' }, status: 'succeeded' });
  e.message('result-r1', { sender: 'agent', senderName: 'Builder', runId: 'r1', text: '## Done\n\nThe **build** passed: `npm test` ok.\n```\nlog\n```' });
  e.db.put('runs', { id: 'r2', projectId: P, conversationId: 'c2', roleId: 'c', roleSnapshot: { name: 'Checker' }, status: 'failed' });
  e.message('result-r2', { conversationId: 'c2', sender: 'agent', senderName: 'Checker', runId: 'r2', text: 'Run failed: CLI exited' });
  e.message('result-r3', { sender: 'agent', senderName: 'Builder', kind: 'user_question', text: 'Merge it now?' });
  e.message('lost', { sender: 'system', kind: 'connection_lost', text: 'Debian dropped while Builder was working' });
  e.message('h1', { sender: 'human', text: 'ok' });
  e.message('internal', { sender: 'agent', senderName: 'Builder', visibility: 'internal', id: 'result-x', text: 'hidden' });
  e.db.put('approvals', { id: 'q1', runId: 'r1', kind: 'question', status: 'pending', createdAt: '2026-12-02T10:00:01Z', questions: [{ question: 'Which branch?' }] });
  assert.equal(e.push.scan(), 5);
  await e.flush();
  const bodies = e.sent.map(item => item.body);
  assert.deepEqual(bodies.map(b => [b.tags[0], b.title, b.message]), [
    ['reply', 'Demo · Builder', 'Done The build passed: npm test ok.'],
    ['failure', 'Demo · Release · something failed', 'Checker: Run failed: CLI exited'],
    ['answer', 'Demo · waiting for your answer', 'Builder: Merge it now?'],
    ['failure', 'Demo · something failed', 'Debian dropped while Builder was working'],
    ['answer', 'Demo · waiting for your answer', 'Builder: Which branch?']
  ]);
  assert.equal(e.sent[0].url, 'https://relay.example.com/wb-push/');
  assert.equal(e.sent[0].init.headers.authorization, `Bearer ${SEND}`);
  assert.equal(bodies[0].topic, 'wb-0123456789ab');
  assert.equal(bodies[0].click, 'https://relay.example.com/?open=chat&project=p1&conversation=p1');
  assert.equal(bodies[1].click, 'https://relay.example.com/?open=chat&project=p1&conversation=c2');
  assert.deepEqual([bodies[0].priority, bodies[2].priority], [3, 4]);
  // One sequence per chat, so the phone replaces the older notification of that chat.
  assert.equal(bodies[0].sequence_id, bodies[2].sequence_id);
  assert.notEqual(bodies[0].sequence_id, bodies[1].sequence_id);
  assert.match(bodies[0].sequence_id, /^wb[0-9a-f]{24}$/);
  // Nothing new: nothing sent again.
  assert.equal(e.push.scan(), 0);
});

test('switched-off events and a chat someone is watching are skipped; a stale page report expires', async () => {
  const e = env();
  e.push.configure({ code: code(), events: { reply: false } });
  e.db.put('runs', { id: 'r1', projectId: P, roleSnapshot: { name: 'Builder' }, status: 'succeeded' });
  e.message('result-r1', { sender: 'agent', senderName: 'Builder', text: 'done' });
  assert.equal(e.push.scan(), 0);
  e.push.configure({ events: { reply: true } });
  e.push.presence('tab-0000001', { projectId: P, conversationId: P, visible: true });
  e.message('result-r2', { sender: 'agent', senderName: 'Builder', text: 'done again' });
  assert.equal(e.push.scan(), 0, 'the chat is on screen');
  e.message('result-r3', { conversationId: 'c2', sender: 'agent', senderName: 'Builder', text: 'other chat' });
  assert.equal(e.push.scan(), 1, 'another chat still notifies');
  e.tick(46000);
  e.message('result-r4', { sender: 'agent', senderName: 'Builder', text: 'later' });
  assert.equal(e.push.scan(), 1, 'the page stopped reporting');
  e.push.presence('tab-0000001', { projectId: P, visible: true });
  e.push.presence('tab-0000001', { visible: false });
  e.message('result-r5', { sender: 'agent', senderName: 'Builder', text: 'hidden page' });
  assert.equal(e.push.scan(), 1);
  assert.throws(() => e.push.presence('x', {}), /Invalid|无效/);
});

test('a test goes out at once; a failing push server is retried twice and logged once; at most 20 a minute', async () => {
  const e = env({ ok: false });
  assert.rejects(() => e.push.test(), /not set up|还没设置/);
  e.push.configure({ code: code() });
  await assert.rejects(() => e.push.test(), /push server|推送服务/);
  assert.deepEqual(e.scheduled, [], 'a test is not retried');
  for (let i = 0; i < 25; i++) e.message(`result-x${i}`, { sender: 'agent', senderName: 'Builder', text: `n${i}` });
  e.push.scan(); await e.flush();
  assert.equal(e.sent.length, 1 + 19, 'the test counted toward the minute');
  assert.deepEqual(e.scheduled.slice(0, 2), [5000, 5000]);
  assert.equal(e.errors.length, 1);
  assert.doesNotMatch(e.errors[0], /tk_/);
});

test('notification text is one plain line; a notification link opens its group chat', () => {
  assert.equal(plainLine('# Title\n\n- **a** [link](https://x) `code`\n```js\nhidden\n```\nend'), 'Title a link code end');
  assert.equal(plainLine('x'.repeat(300)).length, 180);
  const store = new Map(), session = { setItem: (k, v) => store.set(k, v) };
  assert.equal(placeFromLink({ search: '?open=chat&project=p1&conversation=c2' }, session), true);
  assert.deepEqual(Object.fromEntries(store), { 'agent-workbench.navigation-mode': 'groups', 'agent-workbench.project': 'p1', 'agent-workbench.conversation': 'c2' });
  assert.equal(placeFromLink({ search: '?share=group&projectId=p1' }, session), false);
  assert.equal(placeFromLink({ search: '?open=chat' }, session), false);
});
