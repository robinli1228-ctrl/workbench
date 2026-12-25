// Phone notifications through the person's own push server: the install script's code is kept on Home (tokens never reach the
// page), only what arrives after the code was pasted is sent, one notification per answer / reply / failure, never for a chat
// being watched, and the newest per chat replaces the older one on the phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { PushNotifications, parsePushCode, plainLine } from '../src/push-notifications.mjs';
import { placeFromLink, LINK_KEYS } from '../public/last-place.js';

const P = 'p1', SEND = `tk_${'a'.repeat(29)}`, READ = `tk_${'b'.repeat(29)}`;
const code = (data = {}) => `wbpush:${Buffer.from(JSON.stringify({ url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: SEND, read: READ, ...data })).toString('base64url')}`;

function env({ ok = true } = {}) {
  const db = new Store(':memory:');
  // It creates the index the list reads the open questions of the Sessions page from.
  new NativeTurnsHome({ db });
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
  // Cards go by id, whatever the Worker's clock says (this one claims a time before the code was pasted).
  e.db.put('approvals', { id: 'q1', runId: 'r1', kind: 'question', status: 'pending', createdAt: '2020-01-01T00:00:00Z', questions: [{ question: 'Which branch?' }] });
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
  // One sequence per chat and kind: a later reply would replace a reply, never the waiting answer.
  assert.notEqual(bodies[0].sequence_id, bodies[2].sequence_id);
  assert.equal(bodies[2].sequence_id, bodies[4].sequence_id);
  assert.notEqual(bodies[0].sequence_id, bodies[1].sequence_id);
  assert.match(bodies[0].sequence_id, /^wb[0-9a-f]{24}$/);
  // Nothing new: nothing sent again, the waiting card included.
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

test('a failing push server is retried twice and logged once; at most 20 a minute', async () => {
  const e = env({ ok: false });
  e.push.configure({ code: code() });
  for (let i = 0; i < 25; i++) e.message(`result-x${i}`, { sender: 'agent', senderName: 'Builder', text: `n${i}` });
  e.push.scan(); await e.flush();
  assert.equal(e.sent.length, 20);
  assert.deepEqual(e.scheduled.slice(0, 2), [5000, 5000]);
  assert.equal(e.errors.length, 2, 'one send failure and one limit notice');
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
  assert.deepEqual(LINK_KEYS, ['open', 'project', 'conversation']);
});

test('cards already waiting when the code is pasted are not sent; permission requests and needs-input replies are answers; stopped turns and the platform assistant notify nothing', async () => {
  const e = env();
  e.db.put('runs', { id: 'r1', projectId: P, conversationId: P, roleSnapshot: { name: 'Builder' }, status: 'running' });
  e.db.put('approvals', { id: 'old', runId: 'r1', kind: 'question', status: 'pending', questions: [{ question: 'old?' }] });
  e.push.configure({ code: code() });
  e.db.put('approvals', { id: 'r1:7', runId: 'r1', status: 'pending', method: 'item/commandExecution/requestApproval', params: { item: { command: 'rm -rf build' } } });
  e.db.put('approvals', { id: 'r1:8', runId: 'r1', status: 'pending', method: 'item/fileChange/requestApproval', params: {} });
  e.db.put('runs', { id: 'r2', projectId: P, roleSnapshot: { name: 'Builder' }, status: 'succeeded' });
  e.db.put('runReports', { id: 'r2', verdict: 'needs_input' });
  e.message('result-r2', { sender: 'agent', senderName: 'Builder', text: 'Your confirmation is needed: deploy?' });
  e.db.put('runs', { id: 'r3', projectId: P, roleSnapshot: { name: 'Builder' }, status: 'interrupted' });
  e.message('result-r3', { sender: 'agent', senderName: 'Builder', text: 'Run stopped' });
  e.db.put('projects', { id: 'sys', name: 'Platform', systemConfig: true });
  e.message('result-r4', { projectId: 'sys', conversationId: 'sys', sender: 'agent', senderName: 'Assistant', text: 'set up done' });
  assert.equal(e.push.scan(), 3);
  await e.flush();
  assert.deepEqual(e.sent.map(item => [item.body.tags[0], item.body.message]), [
    ['answer', 'Builder: Your confirmation is needed: deploy?'],
    ['answer', 'Builder: wants to run: rm -rf build'],
    ['answer', 'Builder: wants to change files; approve or decline in the chat']
  ]);
  // Answered cards leave the list; the remembered ids shrink with them.
  e.db.put('approvals', { ...e.db.get('approvals', 'r1:7'), status: 'approved' });
  e.push.scan();
  assert.deepEqual(e.db.get('pushNotifications', 'state').approvals.sort(), ['old', 'r1:8']);
});

test('only replies are limited; answers and failures always go out; a retry stops once the code changed', async () => {
  const e = env();
  e.push.configure({ code: code() });
  for (let i = 0; i < 25; i++) e.message(`result-x${i}`, { sender: 'agent', senderName: 'Builder', text: `n${i}` });
  e.db.put('runs', { id: 'f1', projectId: P, roleSnapshot: { name: 'Builder' }, status: 'failed' });
  e.message('result-f1', { sender: 'agent', senderName: 'Builder', text: 'Run failed' });
  e.push.scan(); await e.flush();
  assert.equal(e.sent.filter(item => item.body.tags[0] === 'reply').length, 20);
  assert.equal(e.sent.filter(item => item.body.tags[0] === 'failure').length, 1);
  assert.equal(e.errors.length, 1, 'the limit is logged once');
  // A send that failed is not retried with an old code.
  const failing = env({ ok: false }), retries = [];
  failing.push.schedule = (fn, ms) => { retries.push(fn); return null; };
  failing.push.configure({ code: code() });
  failing.message('result-y', { sender: 'agent', senderName: 'Builder', text: 'y' });
  failing.push.scan(); await failing.flush();
  assert.equal(failing.sent.length, 1);
  failing.push.configure({ code: '' });
  retries[0](); await failing.flush();
  assert.equal(failing.sent.length, 1);
});

test('the reminder list keeps a question until it is answered; opening its chat only takes failures off', () => {
  const { db, push, message } = env();
  push.desktopInbox();
  db.put('runs', { id: 'r1', projectId: P, status: 'waiting_user', roleSnapshot: { name: 'Planner' } });
  db.put('approvals', { id: 'card', runId: 'r1', kind: 'question', status: 'pending', questions: [{ question: 'Which one?' }] });
  db.put('runs', { id: 'r2', projectId: P, taskId: 't2', status: 'failed' }); message('result-r2', { sender: 'agent', senderName: 'Reviewer', text: 'broke' });
  db.put('runs', { id: 'r3', projectId: P, taskId: 't3', status: 'succeeded' }); db.put('runReports', { id: 'r3', verdict: 'needs_input' });
  message('result-r3', { sender: 'agent', senderName: 'Tester', text: 'Confirm the plan?' });
  const listed = () => push.desktopInbox().map(item => item.id);
  assert.deepEqual(listed(), ['card', 'result-r3', 'result-r2']);
  const open = () => push.readDesktopChat({ projectId: P, conversationId: P, receiptCursor: db.latestReceiptSeq() });
  assert.equal(open(), true);
  assert.deepEqual(listed(), ['card', 'result-r3'], 'opening the chat answers nothing');
  assert.equal(open(), false);
  // A list saved by an older Home had hidden the opened card.
  db.put('pushNotifications', { ...db.get('pushNotifications', 'desktop'), seenCards: ['card'] });
  assert.deepEqual(listed(), ['card', 'result-r3']);
  // A question that arrives in a chat that is being read is a question all the same.
  db.put('runs', { id: 'r4', projectId: P, taskId: 't4', status: 'succeeded' }); db.put('runReports', { id: 'r4', verdict: 'needs_input' });
  message('result-r4', { sender: 'agent', senderName: 'Tester', text: 'And this?' }); open();
  assert.deepEqual(listed(), ['card', 'result-r4', 'result-r3']);
  message('reminder', { sender: 'human', scheduledJobId: 'job', text: 'time is up' }); message('elsewhere', { sender: 'human', conversationId: 'c2', text: 'hello' }); message('visitor', { sender: 'human', guest: true, text: 'nice' });
  assert.deepEqual(listed(), ['card', 'result-r4', 'result-r3'], 'neither a timer, a message in another chat nor a guest is an answer');
  message('answer', { sender: 'human', text: 'yes to both' });
  assert.deepEqual(listed(), ['card']);
  for (const status of ['reconciling', 'stopping']) { db.put('runs', { ...db.get('runs', 'r1'), status }); assert.deepEqual(listed(), [], `nobody can answer while the run is ${status}`); }
  db.put('runs', { ...db.get('runs', 'r1'), status: 'waiting_user' }); assert.deepEqual(listed(), ['card'], 'the device is back');
  db.put('approvals', { ...db.get('approvals', 'card'), status: 'responding' });
  assert.deepEqual(listed(), []);
});

test('questions and failed replies of the Sessions page are listed too', () => {
  const { db } = env(), SID = '00000000-1111-4222-8333-444444444444';
  const push = new PushNotifications({ db, sessionTitle: (nodeId, runtime, sessionId) => sessionId === SID ? 'Fix the queue' : null });
  const turns = new NativeTurnsHome({ db, send() {}, online: () => true, change() {}, assertIdle() {}, attachments: { resolve: () => [] }, onTurn: turn => push.sessionTurn(turn) });
  let n = 0; const send = (more = {}) => turns.create('n1', { capabilities: { nativeTurns: 3 } }, { runtime: 'claude', sessionId: SID, clientTurnId: `client-${++n}00000`, text: 'go', ...more });
  const event = (turn, event) => turns.receive('n1', { type: 'native_turn_event', id: turn.id, event }), end = (turn, status, error) => event(turn, { kind: 'status', status, error });
  const early = send(); end(early, 'failed', 'before the list was ever opened');
  assert.deepEqual(push.desktopInbox(), []);
  const asking = send(); event(asking, { kind: 'status', status: 'running' });
  event(asking, { kind: 'question', id: 'q1', questions: [{ id: 'one', question: 'Which **branch**?' }] });
  assert.deepEqual(push.desktopInbox(), [{ id: `${asking.id}:q1`, kind: 'approval', nodeId: 'n1', runtime: 'claude', sessionId: SID, chat: 'Fix the queue', role: '', text: 'Which branch?' }]);
  turns.answer('n1', asking.id, { questionId: 'q1', answers: { one: 'main' } });
  assert.deepEqual(push.desktopInbox(), [], 'answered, even before the device confirms it');
  event(asking, { kind: 'question_resolved', id: 'q1' }); end(asking, 'failed', 'API error 500');
  const [failed] = push.desktopInbox();
  assert.deepEqual([failed.id, failed.kind, failed.sessionId, failed.text], [asking.id, 'failure', SID, 'API error 500']);
  const online = turns.online; turns.online = () => false; assert.throws(() => send()); turns.online = online;
  const dispatch = turns.dispatch; turns.dispatch = () => { throw Error('occupied'); }; assert.throws(() => send(), /occupied/); delete turns.dispatch; assert.equal(turns.dispatch, dispatch);
  assert.equal(push.desktopInbox().length, 1, 'a refused message changes nothing');
  const next = send();
  assert.deepEqual(push.desktopInbox(), [], 'the person is back in that session');
  end(next, 'failed', 'again'); assert.deepEqual(push.acknowledgeDesktop([next.id]), []);
  const compact = send({ control: 'compact', text: '' }); end(compact, 'failed', 'nothing to compact');
  assert.deepEqual(push.desktopInbox(), [], 'a failed control is no reply');
  assert.equal(push.scan(), 0, 'nothing of this goes to the phone');
});

test('what is read while a read report is on its way is reported right after it', async () => {
  const { createChatReadReporter } = await import('../public/notification-settings.js');
  let receipt = { projectId: P, conversationId: P, receiptCursor: 1 }, answer;
  const sent = [], report = createChatReadReporter({ snapshot: () => receipt, changed() {},
    api: (_path, { json }) => { sent.push(json.receiptCursor); return new Promise((resolve, reject) => { answer = { resolve, reject }; }); } });
  const first = report();
  receipt = { ...receipt, receiptCursor: 2 }; await report(); receipt = { ...receipt, receiptCursor: 3 }; await report();
  assert.deepEqual(sent, [1], 'one report at a time');
  answer.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [1, 3]);
  answer.resolve(); await first; await report();
  assert.deepEqual(sent, [1, 3], 'nothing new, nothing sent');
  receipt = { ...receipt, receiptCursor: 4 }; const lost = report(); answer.reject(new Error('offline')); await lost; void report();
  assert.deepEqual(sent, [1, 3, 4, 4], 'a lost report goes out again with the next refresh');
});
