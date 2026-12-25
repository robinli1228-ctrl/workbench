// Session-page takeover: exact native resume, idempotent sends, occupancy refusal and no Workbench injection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync, realpathSync, readFileSync } from "node:fs";
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = name => import(pathToFileURL(join(root, 'src', name)).href);
const { NativeTurnsHome, NativeTurnRunner, applyNativeTurnEvent, PAGE_INSTRUCTIONS, PAGE_INSTRUCTIONS_VERSION } = await load('native-turns.mjs');
const { Store } = await load('store.mjs');
const { nativeTurnArgs, NativeCliSession: CliPrintSession, NativeCodexSession, createNativeSession } = await load('native-turn-sessions.mjs');
const { createHomeNativeTurns } = await load('native-turns-home.mjs');
const { receiveTurnFiles } = await load('native-turns-worker.mjs');
const { assertNativeSessionIdle } = await load('native-sessions.mjs');

const SID = '00000000-1111-4222-8333-444444444444';
function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-native-turns-'));
  const db = new Store(join(dir, 'home.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const sent = [];
  const turns = new NativeTurnsHome({ db, send: (nodeId, payload) => sent.push({ nodeId, ...payload }), online: () => true, change() {},
    assertIdle: input => assertNativeSessionIdle(db, { ...input, workspace: null, projectId: null }) });
  return { db, sent, turns, worker: { id: 'n1', capabilities: { nativeTurns: 3 } } };
}

test('a takeover send is idempotent by client ID and forwards only the exact native ID and text', t => {
  const { sent, turns, worker } = home(t);
  const body = { runtime: 'codex', sessionId: SID, clientTurnId: 'client-000001', text: 'continue please' };
  const first = turns.create('n1', worker, body), again = turns.create('n1', worker, body);
  assert.equal(first.id, again.id);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { nodeId: 'n1', type: 'native_turn', id: first.id, deferCapacity: true, runtime: 'codex', sessionId: SID, prompt: 'continue please', attachments: [] });
  assert.throws(() => turns.create('n1', worker, { ...body, text: 'changed' }), /already used/);
  const queued = turns.create('n1', worker, { ...body, clientTurnId: 'client-000002' });
  assert.equal(queued.status, 'waiting'); assert.equal(sent.length, 1, 'a message sent while replying waits in Home, nothing reaches the Worker yet');
});

test('takeover is refused for invalid input, old Workers and sessions owned by a terminal or managed run', t => {
  const { db, turns, worker } = home(t);
  const body = { runtime: 'claude', sessionId: SID, clientTurnId: 'client-000010', text: 'hi' };
  assert.throws(() => turns.create('n1', worker, { ...body, runtime: 'bash' }), /Unsupported CLI/);
  assert.throws(() => turns.create('n1', worker, { ...body, sessionId: '../x' }), /Invalid native session ID/);
  assert.throws(() => turns.create('n1', worker, { ...body, text: '  ' }), /Enter a message/);
  assert.throws(() => turns.create('n1', { capabilities: {} }, body), /Upgrade this Worker/);
  db.put('terminalSessions', { id: 'term-1', status: 'active', nativeSession: { runtime: 'claude', id: SID } });
  assert.throws(() => turns.create('n1', worker, body), /occupied/);
  db.put('terminalSessions', { id: 'term-1', status: 'released', nativeSession: { runtime: 'claude', id: SID } });
  db.put('runs', { id: 'run-1', projectId: 'p1', status: 'running', nativeSession: { runtime: 'claude', id: SID } });
  assert.throws(() => turns.create('n1', worker, body), /managed CLI/);
});

test('turn events keep completed messages in order and ignore updates after the end', () => {
  let turn = { id: 'x', status: 'queued', text: '' };
  for (const event of [{ kind: 'status', status: 'running' }, { kind: 'text', text: 'Hel' }, { kind: 'text', text: 'lo' }, { kind: 'message', text: 'Hello' },
    { kind: 'text', text: 'Done' }, { kind: 'message', text: 'Done.' }, { kind: 'tool', text: 'shell', item: { id: 'a', name: 'shell', status: 'inProgress' } }, { kind: 'status', status: 'succeeded' }, { kind: 'status', status: 'running' }])
    turn = applyNativeTurnEvent(turn, event);
  assert.equal(turn.text, 'Hello\n\nDone.');
  assert.equal(turn.status, 'succeeded');
  assert.deepEqual(turn.events.map(e => e.type), ['text', 'message', 'text', 'message', 'tool']);
  assert.equal(applyNativeTurnEvent({ status: 'stopping' }, { kind: 'status', status: 'running' }).status, 'stopping');
});

test('a disconnect or a Home restart keeps a turn running until the Worker is back and says what it still runs', t => {
  const { db, turns, worker } = home(t);
  const turn = turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000020', text: 'go' });
  turns.disconnected('n1');
  assert.equal(db.get('nativeTurns', turn.id).status, 'queued', 'the turn is not ended by the disconnect');
  assert.ok(db.get('nativeTurns', turn.id).disconnectedAt);
  assert.ok(turns.list('n1', 'grok', SID)[0].disconnectedAt, 'the page sees the flag');
  // The Worker reconnects and still runs this turn: the flag clears and nothing else changes.
  turns.reconnected('n1', [turn.id]);
  assert.equal(db.get('nativeTurns', turn.id).status, 'queued');
  assert.equal(db.get('nativeTurns', turn.id).disconnectedAt, undefined);
  // The Worker reconnects without it (it restarted): the turn ended while the device was away.
  db.put('nativeTurns', { ...db.get('nativeTurns', turn.id), status: 'running' });
  turns.disconnected('n1'); turns.reconnected('n1', []);
  assert.equal(db.get('nativeTurns', turn.id).status, 'interrupted');
  assert.match(db.get('nativeTurns', turn.id).error, /reconnected without/);
  // The same for one the device never confirmed: the note says to look before sending it again.
  const unread = turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000022', text: 'lost?' });
  turns.disconnected('n1'); turns.reconnected('n1', []);
  assert.equal(db.get('nativeTurns', unread.id).status, 'interrupted');
  assert.match(db.get('nativeTurns', unread.id).error, /connection was lost while this message was being sent/);
  // A Home restart is the same outage: the turn waits for its device, which then names it or not.
  const second = turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000021', text: 'again' });
  db.put('nativeTurns', { ...db.get('nativeTurns', second.id), status: 'running' });
  turns.recover();
  assert.equal(db.get('nativeTurns', second.id).status, 'running');
  assert.ok(db.get('nativeTurns', second.id).disconnectedAt);
  turns.reconnected('n1', [second.id]);
  assert.equal(db.get('nativeTurns', second.id).status, 'running');
  assert.equal(db.get('nativeTurns', second.id).disconnectedAt, undefined);
  turns.recover(); turns.reconnected('n1', []);
  assert.equal(db.get('nativeTurns', second.id).status, 'interrupted');
});

test('the Worker buffers what its turns report while Home is away, delivers it in order on resume, and stops nothing however long that takes', async () => {
  const created = [], sent = [];
  const runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: options => { const s = residentFake(created)(options); s.hold = true; return s; } });
  await runner.start({ id: 'k1', runtime: 'codex', sessionId: SID, prompt: 'long' });
  const before = sent.length;
  runner.suspend();
  created[0].options.emit('message', { text: 'still working' });
  created[0].options.emit('tool', { text: 'Bash', item: { id: 't1', name: 'Bash', status: 'completed' } });
  assert.equal(sent.length, before, 'nothing is sent while Home is away');
  assert.deepEqual(runner.activeIds(), ['k1']);
  assert.equal(created[0].shutdowns, 0, 'the CLI keeps running');
  runner.resume();
  assert.deepEqual(sent.slice(before).map(m => m.event.kind), ['message', 'tool'], 'buffered events arrive in order');
  created[0].options.emit('message', { text: 'live again' });
  assert.equal(sent.at(-1).event.text, 'live again', 'after resume events go out at once');
  // Another outage: the pieces of one text wait as one report, and the ending comes last.
  runner.suspend(); runner.suspend();
  const again = sent.length;
  for (const text of ['one ', 'two ', 'three']) created[0].options.emit('text', { text, messageId: 'm1' });
  created[0].options.emit('text', { text: 'other', messageId: 'm2' });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(created[0].stops || 0, 0, 'nobody stops the CLI');
  created[0].options.emit('status', { status: 'succeeded' });
  assert.equal(sent.length, again);
  runner.resume();
  assert.deepEqual(sent.slice(again).filter(m => m.event.kind === 'text').map(m => m.event.text), ['one two three', 'other']);
  assert.equal(sent.filter(m => m.id === 'k1').at(-1).event.status, 'succeeded');
  assert.deepEqual(runner.activeIds(), []);
});

test('a turn that ends during the blip is still named on reconnection, so Home settles it by its own report, not as lost', async t => {
  const created = [], sent = [];
  const runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: options => { const s = residentFake(created)(options); s.hold = true; return s; } });
  await runner.start({ id: 'b1', runtime: 'codex', sessionId: SID, prompt: 'long' });
  runner.suspend();
  created[0].options.emit('message', { text: 'done while away' }); created[0].options.emit('status', { status: 'succeeded' });
  assert.deepEqual(runner.activeIds(), ['b1'], 'the finished turn still waits in the buffer');
  // Home: the registration names b1, so it stays; the buffered succeeded report then ends it without an error.
  const { db, turns, worker } = home(t);
  const turn = turns.create('n1', worker, { runtime: 'codex', sessionId: SID, clientTurnId: 'client-000030', text: 'long' });
  turns.disconnected('n1'); turns.reconnected('n1', [turn.id]);
  assert.equal(db.get('nativeTurns', turn.id).error, undefined);
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'message', text: 'done while away' } });
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'status', status: 'succeeded' } });
  assert.equal(db.get('nativeTurns', turn.id).status, 'succeeded'); assert.equal(db.get('nativeTurns', turn.id).error, undefined);
  runner.resume();
  assert.deepEqual(runner.activeIds(), []);
  // A full buffer sheds old text first and never the ending status.
  const r2 = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: residentFake([]) });
  r2.suspend(); for (let i = 0; i < 20000; i++) r2.post({ type: 'native_turn_event', id: 'x', event: { kind: 'log', text: String(i) } });
  r2.post({ type: 'native_turn_event', id: 'x', event: { kind: 'status', status: 'succeeded' } });
  assert.equal(r2.outbox.length, 20000); assert.equal(r2.outbox[0].event.text, '1'); assert.equal(r2.outbox.at(-1).event.kind, 'status');
  // Size counts too: large tool reports leave oldest first, the ending stays.
  for (let i = 0; i < 40; i++) r2.post({ type: 'native_turn_event', id: 'y', event: { kind: 'tool', item: { id: String(i), output: 'z'.repeat(1024 * 1024) } } });
  const kept = r2.outbox.filter(m => m.id === 'y').map(m => m.event.item.id);
  assert.ok(kept.length <= 16 && kept.at(-1) === '39', 'the newest reports are the ones kept');
  assert.ok(r2.outbox.some(m => m.event.status === 'succeeded'));
  assert.equal(r2.outboxBytes, r2.outbox.reduce((sum, m) => sum + JSON.stringify(m).length, 0), 'the size is counted right');
  r2.resume();
});

test('what was sent into a link that was already dead arrives after all, and what had arrived is not taken twice', async t => {
  const { db, turns, worker } = home(t), created = [];
  const turn = turns.create('n1', worker, { runtime: 'codex', sessionId: SID, clientTurnId: 'client-000040', text: 'long' });
  // `wire` is the link: it delivers, or it swallows without anybody noticing.
  let delivers = true; const crossed = [];
  const runner = new NativeTurnRunner({ send: m => { if (delivers) { crossed.push(m); turns.receive('n1', m); } }, resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: options => { const s = residentFake(created)(options); s.hold = true; return s; } });
  runner.resume({ confirming: true });
  await runner.start({ id: turn.id, runtime: 'codex', sessionId: SID, prompt: 'long' });
  const say = text => created[0].options.emit('text', { text, messageId: 'm1' }), read = () => db.get('nativeTurns', turn.id);
  say('one ');
  const marked = runner.marked;
  say('two ');
  runner.confirm(marked);
  assert.deepEqual(runner.outbox.map(m => m.event.text), ['two '], 'an answered ping proves only what was sent before it');
  delivers = false;
  say('three ');
  runner.suspend(); turns.disconnected('n1');
  assert.equal(runner.marked, 0, 'a ping on the next link proves nothing before the reports went out on it');
  say('four '); say('five');
  created[0].options.emit('status', { status: 'succeeded' });
  assert.deepEqual(runner.outbox.map(m => m.event.text ?? m.event.status), ['two ', 'three ', 'four five', 'succeeded'], 'only pieces that never left are joined');
  assert.deepEqual(runner.activeIds(), [turn.id]);
  delivers = true; crossed.length = 0;
  turns.reconnected('n1', runner.activeIds()); runner.resume({ confirming: true });
  assert.equal(crossed.length, 4);
  assert.equal(read().status, 'succeeded'); assert.equal(read().text, 'one two three four five');
  assert.equal(read().events.filter(e => e.type === 'text').map(e => e.payload.text).join(''), 'one two three four five');
  // Still nobody confirmed them: another loss right now repeats them, and Home skips all of it.
  runner.suspend(); runner.resume({ confirming: true });
  assert.equal(read().text, 'one two three four five');
  runner.confirm(runner.marked);
  assert.deepEqual([runner.outbox.length, runner.outboxBytes, runner.activeIds()], [0, 0, []]);
  assert.equal(turns.list('n1', 'codex', SID)[0].reportSeq, undefined, 'the page does not get the bookkeeping');
  // A Home that cannot skip repeats gets only what never left.
  runner.post({ type: 'native_turn_event', id: 'z', event: { kind: 'log', text: 'sent' } });
  runner.suspend(); runner.post({ type: 'native_turn_event', id: 'z', event: { kind: 'log', text: 'waited' } });
  crossed.length = 0; runner.resume();
  assert.deepEqual(crossed.map(m => m.event.text), ['waited']); assert.equal(runner.outbox.length, 0);
});

test('a message the device turned away and Home sent again is not turned away twice by a repeated report', async t => {
  const { db, turns, worker } = home(t);
  const turn = turns.create('n1', worker, { runtime: 'codex', sessionId: SID, clientTurnId: 'client-000041', text: 'go' });
  const away = { type: 'native_turn_event', id: turn.id, epoch: 'e1', seq: 7, event: { kind: 'status', status: 'deferred', deferReason: 'capacity_full' } };
  turns.receive('n1', away);
  assert.equal(db.get('nativeTurns', turn.id).status, 'waiting');
  turns.dispatch(db.get('nativeTurns', turn.id));
  turns.receive('n1', away);
  assert.equal(db.get('nativeTurns', turn.id).status, 'queued', 'the repeat is skipped');
  // A restarted device counts from one again.
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, epoch: 'e2', seq: 1, event: { kind: 'status', status: 'running' } });
  assert.equal(db.get('nativeTurns', turn.id).status, 'running');
});

test('what the person did while the device was away is done when it is back: a deleted message never runs, an answer arrives', async t => {
  const { db, sent, turns } = home(t), worker = { id: 'n1', capabilities: { nativeTurns: 3, nativeSupplement: 1 } }; db.put('workers', worker);
  let online = true; turns.online = () => online;
  const send = (n, text) => turns.create('n1', worker, { runtime: 'claude', sessionId: SID, clientTurnId: `client-00005${n}`, text });
  const event = (id, event) => turns.receive('n1', { type: 'native_turn_event', id, event }), read = turn => db.get('nativeTurns', turn.id), kinds = () => sent.map(m => m.type);
  const reply = send(0, 'work'), added = send(1, 'one more thing');
  event(reply.id, { kind: 'status', status: 'running' }); event(reply.id, { kind: 'question', id: 'q1', questions: [{ id: 'one', question: 'Which?' }] });
  event(reply.id, { kind: 'question_resolved', id: 'q1' }); event(reply.id, { kind: 'status', status: 'running' });
  turns.steer('n1', added.id); assert.equal(read(added).supplementOf, reply.id);
  online = false; turns.disconnected('n1');
  turns.withdraw('n1', added.id, { cancelSupplement: true }); sent.length = 0;
  online = true; turns.reconnected('n1', [reply.id]);
  assert.deepEqual(kinds(), ['native_turn_supplement_cancel'], 'the wish to delete is told again');
  // The reply ends before the CLI says anything about it.
  event(reply.id, { kind: 'status', status: 'succeeded' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(read(added).status, 'cancelled'); assert.equal(read(added).withdrawn, true);
  assert.ok(!kinds().includes('native_turn'), 'a deleted message is not sent on its own');
  // An answer given while the device is away is kept and sent when it is back.
  const asking = send(2, 'ask me'); event(asking.id, { kind: 'status', status: 'running' }); event(asking.id, { kind: 'question', id: 'q2', questions: [{ id: 'one', question: 'Which?' }] });
  online = false; turns.disconnected('n1'); turns.answer('n1', asking.id, { questionId: 'q2', answers: { one: 'main' } }); sent.length = 0;
  assert.throws(() => turns.answer('n1', asking.id, { questionId: 'q2', answers: { one: 'other' } }), /no longer waiting/);
  online = true; turns.reconnected('n1', [asking.id]);
  const answers = () => sent.map(({ type, questionId, answers, again }) => ({ type, questionId, answers, again }));
  assert.deepEqual(answers(), [{ type: 'native_turn_answer', questionId: 'q2', answers: { one: ['main'] }, again: undefined }]);
  event(asking.id, { kind: 'question_resolved', id: 'q2' });
  // One given just as the link died unnoticed is sent again as such; a password is not kept until the device is back.
  event(asking.id, { kind: 'question', id: 'q3', questions: [{ id: 'one', question: 'Which?' }] }); turns.answer('n1', asking.id, { questionId: 'q3', answers: { one: 'main' } });
  turns.disconnected('n1'); sent.length = 0; turns.reconnected('n1', [asking.id]); assert.equal(answers()[0].again, true); event(asking.id, { kind: 'question_resolved', id: 'q3' });
  event(asking.id, { kind: 'question', id: 'q4', questions: [{ id: 'one', question: 'Password?', secret: true }] }); online = false;
  assert.throws(() => turns.answer('n1', asking.id, { questionId: 'q4', answers: { one: 'hunter2' } }), /offline/); assert.ok(!JSON.stringify(read(asking)).includes('hunter2')); online = true;
  // Deleted while the credentials for sending it are looked up.
  const late = send(3, 'too late'); turns.steer('n1', late.id); event(asking.id, { kind: 'question_resolved', id: 'q4' }); turns.steer('n1', late.id); assert.equal(read(late).supplementOf, asking.id);
  let found; turns.gitCredential = () => new Promise(resolve => { found = resolve; }); sent.length = 0;
  event(asking.id, { kind: 'status', status: 'succeeded' }); turns.withdraw('n1', late.id, { cancelSupplement: true }); found(null); await new Promise(resolve => setImmediate(resolve));
  assert.equal(read(late).status, 'cancelled'); assert.ok(!kinds().includes('native_turn'));
  // One that had arrived the first time leaves no complaint in the reply.
  const told = [], runner = new NativeTurnRunner({ send: m => told.push(m.event.kind), resolveSession: async () => ({}), createSession() {} });
  runner.answer('x', { questionId: 'q2', again: true }); runner.answer('x', { questionId: 'q2' });
  assert.deepEqual(told, ['question_resolved', 'log', 'question_resolved']);
});

test('messages that wait on a device whose link is being renewed go on when that is done', async t => {
  const { db, sent, turns, worker } = home(t); let online = true; turns.online = () => online;
  const turn = turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000060', text: 'go' });
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'status', status: 'deferred', deferReason: 'device_leaving' } });
  online = false; turns.disconnected('n1'); turns.reconnected('n1', []); sent.length = 0;
  assert.equal(db.get('nativeTurns', turn.id).status, 'waiting', 'the device is held while its link is renewed');
  online = true; turns.resumeQueues('n1'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.map(m => m.type), ['native_turn']);
});

test('a question survives a full buffer, and one long joined text does not push the steps out of the reply', () => {
  const sent = [], runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({}), createSession() {} });
  runner.resume({ confirming: true }); runner.suspend();
  runner.event('a', { kind: 'question', id: 'q1', questions: [{ id: 'one', question: 'Which?' }] });
  for (let i = 0; i < 40; i++) runner.post({ type: 'native_turn_event', id: 'b', event: { kind: 'tool', item: { id: String(i), output: 'z'.repeat(1024 * 1024) } } });
  assert.equal(runner.outbox[0].event.kind, 'question'); assert.ok(runner.outbox.length < 20);
  let turn = { status: 'running', text: '', events: [] };
  for (let i = 0; i < 30; i++) turn = applyNativeTurnEvent(turn, { kind: 'tool', item: { id: String(i), name: 'Bash', status: 'completed' } });
  turn = applyNativeTurnEvent(turn, { kind: 'text', messageId: 'm1', text: '\u5b57'.repeat(60000) });
  assert.equal(turn.text.length, 60000); assert.equal(turn.events.length, 31); assert.equal(turn.events.at(-1).payload.text.length, 8000);
});

test('with a Home that gives a lost device up after 4 minutes the Worker stops its CLIs after 3, otherwise never', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const confirming of [false, true]) {
    const created = [], runner = new NativeTurnRunner({ send() {}, resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: residentFake(created) });
    runner.resume({ confirming });
    await runner.start({ id: 'k1', runtime: 'codex', sessionId: SID, prompt: 'x' });
    runner.suspend(); t.mock.timers.tick(2 * 60000); runner.suspend(); runner.resume({ confirming }); t.mock.timers.tick(2 * 60000);
    assert.equal(created[0].shutdowns, 0, 'a short outage stops nothing');
    runner.suspend(); t.mock.timers.tick(3 * 60000 + 1);
    assert.equal(created[0].shutdowns, confirming ? 0 : 1);
  }
});

test('page instructions go once per session and version, like group-chat role instructions, and only to a Worker that uses them', t => {
  const { db, sent, turns } = home(t);
  db.put('workers', { id: 'n1', capabilities: { nativeTurns: 3, nativePageInstructions: 1 } });
  const worker = db.get('workers', 'n1'), end = (id, status) => turns.receive('n1', { type: 'native_turn_event', id, event: { kind: 'status', status } });
  const send = (n, extra = {}) => turns.create('n1', worker, { runtime: 'claude', sessionId: SID, clientTurnId: `client-00000${n}`, text: `ask ${n}`, ...extra });
  // The first turn carries them; it fails before reaching the model, so the next one carries them again.
  const first = send(1);
  assert.deepEqual(sent.at(-1).instructions, { version: PAGE_INSTRUCTIONS_VERSION, text: PAGE_INSTRUCTIONS });
  end(first.id, 'failed');
  const second = send(2);
  assert.ok(sent.at(-1).instructions, 'not delivered yet: sent again');
  turns.receive('n1', { type: 'native_turn_event', id: second.id, event: { kind: 'status', inputDeliveryState: 'accepted' } });
  end(second.id, 'succeeded');
  assert.equal(db.get('nativePageInstructions', `n1/claude/${SID}`).version, PAGE_INSTRUCTIONS_VERSION);
  const third = send(3);
  assert.equal(sent.at(-1).instructions, undefined, 'delivered: never again for this version');
  end(third.id, 'succeeded');
  const grok = turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000004', text: 'hi' });
  // Grok and Agy have no question card on the page: they get only the tools part (platform memory, wb device, wb history).
  const tools = sent.at(-1).instructions;
  assert.match(tools.text, /wb device write/);assert.doesNotMatch(tools.text, /AskUserQuestion/);assert.notEqual(tools.version, PAGE_INSTRUCTIONS_VERSION);
  // Their own version is recorded once accepted, so the next Grok turn carries nothing.
  turns.receive('n1', { type: 'native_turn_event', id: grok.id, event: { kind: 'status', inputDeliveryState: 'accepted' } });
  end(grok.id, 'succeeded');
  assert.equal(db.get('nativePageInstructions', `n1/grok/${SID}`).version, tools.version);
  turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-000006', text: 'again' });
  assert.equal(sent.at(-1).instructions, undefined);
  // An older Worker would drop them, so it gets none and nothing is recorded.
  db.put('workers', { id: 'n1', capabilities: { nativeTurns: 3 } });
  turns.create('n1', db.get('workers', 'n1'), { runtime: 'codex', sessionId: SID, clientTurnId: 'client-000005', text: 'hi' });
  assert.equal(sent.at(-1).instructions, undefined);
});

test('the Worker puts page instructions in front of the prompt, in a system-reminder block, and never on a control turn', async () => {
  const prompts = [];
  const runner = new NativeTurnRunner({ send() {}, resolveSession: async () => ({ workspace: '/tmp/demo' }),
    createSession: options => ({ start: async prompt => { prompts.push(prompt); options.emit('status', { status: 'running', nativeSessionId: SID }); options.emit('status', { status: 'succeeded' }); }, stop: async () => {}, shutdown() {} }) });
  await runner.start({ id: 'p1', runtime: 'grok', sessionId: SID, prompt: 'hello', instructions: { version: 'v1', text: 'Prefer cards.' } });
  assert.equal(prompts[0], '<system-reminder>\nWorkbench page instructions, version v1:\nPrefer cards.\n</system-reminder>\n\nhello');
  await runner.start({ id: 'p2', runtime: 'grok', sessionId: SID, prompt: '/compact', control: 'compact', instructions: { version: 'v1', text: 'Prefer cards.' } });
  assert.equal(prompts[1], '/compact');
});

test('Worker runner resumes the history folder and stops a CLI that returns a different native ID', async () => {
  const events = [], created = [];
  const fake = reply => ({ start: async () => reply(), stop: async () => { fake.stopped = true; }, shutdown() {} });
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }),
    createSession: options => { created.push(options); return fake(() => { options.emit('status', { status: 'running', nativeSessionId: SID }); options.emit('message', { text: 'ok' }); options.emit('status', { status: 'succeeded' }); }); } });
  await runner.start({ id: 't1', runtime: 'codex', sessionId: SID, prompt: 'p' });
  assert.equal(created[0].cwd, '/tmp/demo');
  assert.equal(created[0].resumeSessionId, SID);
  assert.deepEqual(events.filter(e => e.event).map(e => e.event.status || e.event.kind), ['starting', 'starting', 'running', 'message', 'succeeded']);
  assert.equal(runner.size, 0);
  events.length = 0;
  const other = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }),
    createSession: options => fake(() => options.emit('status', { status: 'running', nativeSessionId: 'aaaaaaaa-0000-0000-0000-000000000000' })) });
  await other.start({ id: 't2', runtime: 'codex', sessionId: SID, prompt: 'p' });
  assert.match(events.filter(e => e.event).at(-1).event.error, /different native session/);
  events.length = 0;
  const unknown = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: null }), createSession: () => assert.fail('must not start') });
  await unknown.start({ id: 't3', runtime: 'claude', sessionId: SID, prompt: 'p' });
  assert.match(events.filter(e => e.event).at(-1).event.error, /working folder/);
});

test('native takeover arguments resume exactly and carry no Workbench rules or model override', () => {
  for (const runtime of ['claude', 'grok', 'agy']) {
    const args = nativeTurnArgs(runtime, { cwd: '/tmp/demo', sessionId: SID, prompt: 'hello' });
    assert.ok(args.includes(SID), runtime);
    for (const flag of ['--append-system-prompt', '--rules', '--model', '-m', '--system-prompt-snapshot']) assert.ok(!args.includes(flag), `${runtime} ${flag}`);
  }
  assert.throws(() => nativeTurnArgs('claude', { cwd: '/tmp', sessionId: null, prompt: 'x' }), /exact native session ID/);
});

test('a controlled per-turn Grok executable receives the exact resume and streams its reply', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'grok');
  writeFileSync(bin, `#!/usr/bin/env node\nconst a=process.argv.slice(2);const id=a[a.indexOf('--resume')+1];\nconsole.log(JSON.stringify({type:'system',session_id:id}));\nconsole.log(JSON.stringify({type:'result',subtype:'success',session_id:id,result:'echo:'+a[a.indexOf('-p')+1]+':'+process.cwd()}));\n`);
  chmodSync(bin, 0o755);
  const prior = process.env.GROK_BIN; process.env.GROK_BIN = bin; t.after(() => { if (prior === undefined) delete process.env.GROK_BIN; else process.env.GROK_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => { if (m.event) events.push(m.event); }, resolveSession: async () => ({ workspace: dir }),
    createSession: ({ runtime, cwd, resumeSessionId, emit, keepAlive }) => new CliPrintSession({ cwd, runtime, emit, resumeSessionId, env: process.env, keepAlive }) });
  const done = new Promise(resolve => { const timer = setInterval(() => { if (events.some(e => ['succeeded', 'failed'].includes(e.status))) { clearInterval(timer); resolve(); } }, 20); });
  await runner.start({ id: 't9', runtime: 'grok', sessionId: SID, prompt: 'hi' });
  await done;
  assert.equal(events.at(-1).status, 'succeeded', JSON.stringify(events));
  assert.equal(events.find(e => e.kind === 'message').text, `echo:hi:${dir}`);
});

const fakeProc = () => ({ exitCode: null, signalCode: null, killed: false });
function residentFake(created, { stopStatus = 'interrupted' } = {}) {
  return options => {
    const session = { options, proc: fakeProc(), starts: 0, reuses: 0, shutdowns: 0,
      reuse(next) { this.reuses++; Object.assign(this.options, next); },
      async start(prompt) { this.starts++; this.lastPrompt = prompt; if (!this.hold) { this.options.emit('message', { text: `reply ${this.starts}` }); this.options.emit('status', { status: 'succeeded' }); } },
      async stop() { this.options.emit('status', { status: stopStatus }); },
      shutdown() { this.shutdowns++; this.proc.exitCode = 0; } };
    created.push(session); return session;
  };
}

test('a resident CLI is started once per takeover, reused, counted once and closed on idle or release', async () => {
  const sent = [], created = [];
  const runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: residentFake(created), idleMs: 30 });
  await runner.start({ id: 'r1', runtime: 'claude', sessionId: SID, prompt: 'one' });
  await runner.start({ id: 'r2', runtime: 'claude', sessionId: SID, prompt: 'two' });
  assert.equal(created.length, 1);
  assert.equal(created[0].reuses, 1);
  assert.equal(created[0].options.keepAlive, true);
  assert.equal(runner.size, 1);
  assert.ok(runner.holds('claude', SID));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(runner.size, 0);
  assert.equal(created[0].shutdowns, 1);
  const { epoch, seq, ...closed } = sent.at(-1);
  assert.deepEqual(closed, { type: 'native_takeover_closed', runtime: 'claude', sessionId: SID, reason: 'idle' });
  await runner.start({ id: 'r3', runtime: 'codex', sessionId: SID, prompt: 'three' });
  runner.release('codex', SID);
  assert.equal(created[1].shutdowns, 1);
  assert.equal(sent.at(-1).reason, 'released');
});

test('stop interrupts the current turn but keeps the resident process for the next message', async () => {
  const created = [], sent = [];
  const runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: options => { const s = residentFake(created)(options); s.hold = true; return s; } });
  await runner.start({ id: 's1', runtime: 'codex', sessionId: SID, prompt: 'long' });
  await runner.stop('s1');
  assert.equal(sent.filter(m => m.id === 's1').at(-1).event.status, 'interrupted');
  assert.equal(created[0].shutdowns, 0);
  assert.equal(runner.size, 1);
  created[0].hold = false;
  await runner.start({ id: 's2', runtime: 'codex', sessionId: SID, prompt: 'next' });
  assert.equal(created.length, 1);
  assert.equal(sent.filter(m => m.id === 's2').at(-1).event.status, 'succeeded');
  runner.stopAll();
});

test('Grok has no resident input mode and resumes per turn; images are refused for it and non-image files become paths', async t => {
  const created = [], sent = [];
  const runner = new NativeTurnRunner({ send: m => sent.push(m), resolveSession: async () => ({ workspace: '/tmp/demo' }), createSession: residentFake(created),
    prepareInputs: async m => ({ files: m.files || [], images: m.images || [] }) });
  await runner.start({ id: 'g1', runtime: 'grok', sessionId: SID, prompt: 'look', files: [{ name: 'notes.txt', path: '/data/notes.txt', mime: 'application/octet-stream' }] });
  await runner.start({ id: 'g2', runtime: 'grok', sessionId: SID, prompt: 'again' });
  assert.equal(created.length, 2);
  assert.equal(created[0].options.keepAlive, false);
  assert.equal(created[0].shutdowns, 1);
  assert.match(created[0].lastPrompt, /notes\.txt: \/data\/notes\.txt/);
  assert.equal(runner.size, 0);
  await runner.start({ id: 'g3', runtime: 'grok', sessionId: SID, prompt: 'img', images: [{ mime: 'image/png', data: 'AA==' }] });
  assert.match(sent.at(-1).event.error, /cannot receive images/);
  const { db, worker } = home(t);
  const dir = mkdtempSync(join(tmpdir(), 'wb-native-files-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hook = createHomeNativeTurns({ db, dataDir: dir, send() {}, online: () => true, change() {} }), turns = hook.turns, store = turns.attachments;
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const request = Object.assign((async function* () { yield png; })(), { headers: { 'x-file-name': 'shot.png', 'content-length': String(png.length) } });
  const image = await store.upload(NativeTurnsHome.owner('n1'), request);
  assert.equal(db.get('attachments', image.id), null, 'takeover files never enter group-chat attachments');
  assert.equal(db.get('nativeTurnAttachments', image.id).projectId, 'native:n1');
  assert.equal(image.mime, 'image/png');
  assert.throws(() => turns.create('n1', worker, { runtime: 'grok', sessionId: SID, clientTurnId: 'client-img-01', text: 'x', attachmentIds: [image.id] }), /cannot receive images/);
  assert.throws(() => turns.create('n2', worker, { runtime: 'claude', sessionId: SID, clientTurnId: 'client-img-02', text: 'x', attachmentIds: [image.id] }), /Attachment|attachment/);
  const turn = turns.create('n1', worker, { runtime: 'claude', sessionId: SID, clientTurnId: 'client-img-03', text: 'see', attachmentIds: [image.id] });
  assert.deepEqual(turns.attachmentFor(turn.id, image.id), { owner: 'native:n1', id: image.id });
});

test('turn events retain tools, intermediate messages, errors and phases in order for the page', () => {
  let turn = { id: 'x', status: 'queued', text: '' };
  const steps = [[{ kind: 'status', status: 'starting' }, 'starting'], [{ kind: 'log', text: 'Model is thinking', thinking: true }, 'thinking'],
    [{ kind: 'tool', text: 'Bash', item: { id: 't1', name: 'Bash', input: { command: 'ls' }, status: 'inProgress' } }, 'tool'],
    [{ kind: 'tool', text: 'Bash', item: { id: 't1', status: 'completed', output: 'a.txt' } }, 'working'],
    [{ kind: 'message', text: 'Interim note', phase: 'commentary' }, 'replying']];
  for (const [event, phase] of steps) { turn = applyNativeTurnEvent(turn, event); assert.equal(turn.phase, phase); }
  turn = applyNativeTurnEvent(turn, { kind: 'status', status: 'failed', error: 'boom' });
  assert.deepEqual(turn.events.map(e => e.type), ['log', 'tool', 'tool', 'message', 'error']);
  assert.equal(turn.events[1].payload.item.input.command, 'ls');
  assert.equal(turn.phase, null);
  assert.equal(applyNativeTurnEvent(turn, { kind: 'text', text: 'late' }), turn);
});

test('a resident Claude turn ends with its own result, not one Claude gave a background notice it handled first', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-echo-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'claude');
  // Like Claude after a background task finished: the queued completion notice is answered (with its own result) before
  // the person's message, whose echo then marks where its own reply starts.
  writeFileSync(bin, `#!/usr/bin/env node
const a=process.argv.slice(2);const id=a[a.indexOf('--resume')+1];const out=m=>console.log(JSON.stringify(m));
out({type:'system',session_id:id});
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.type!=='user')return;
 out({type:'system',subtype:'background_tasks_changed',tasks:[]});
 out({type:'assistant',message:{content:[{type:'text',text:'NOTICE'}]}});out({type:'result',subtype:'success',session_id:id,result:'NOTICE'});
 setTimeout(()=>{if(a.includes('--replay-user-messages'))out({type:'user',isReplay:true,uuid:m.uuid,message:m.message,session_id:id});
  out({type:'assistant',message:{content:[{type:'text',text:'answer to '+m.message.content}]}});out({type:'result',subtype:'success',session_id:id,result:'answer to '+m.message.content});},150);});
`.replace('#!/usr/bin/env node\n', '#!/usr/bin/env node\nconst require=(await import("node:module")).createRequire(import.meta.url);\n'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  chmodSync(bin, 0o755);
  const prior = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin; t.after(() => { if (prior === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }),
    createSession: ({ runtime, cwd, resumeSessionId, emit, keepAlive }) => new CliPrintSession({ cwd, runtime, emit, resumeSessionId, env: process.env, keepAlive }) });
  t.after(() => runner.stopAll());
  const ended = id => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(x => x.id === id && ['succeeded', 'failed'].includes(x.event?.status)); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  await runner.start({ id: 'e1', runtime: 'claude', sessionId: SID, prompt: 'continue' });
  assert.equal((await ended('e1')).event.status, 'succeeded');
  const texts = events.filter(e => e.id === 'e1' && ['message', 'text'].includes(e.event?.kind)).map(e => e.event.text).join('|');
  assert.match(texts, /answer to continue/, 'the turn ran to its own reply');
  assert.doesNotMatch(texts, /NOTICE/, "the notice's reply is not shown as this turn's");
});

test('a resident Claude input Claude refuses before its echo ends as not delivered; the process takes the next input', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-refused-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'claude');
  // The first input is refused (its own receipt plus one for another command and one for another session, which must not
  // settle it); the second is echoed and answered.
  writeFileSync(bin, `#!/usr/bin/env node
const a=process.argv.slice(2);const id=a[a.indexOf('--resume')+1];const out=m=>console.log(JSON.stringify(m));let n=0;
require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'spawns'))},'x');out({type:'system',session_id:id});
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.type!=='user')return;n+=1;
 if(n===1){out({type:'command_lifecycle',command_uuid:'other',state:'refused',session_id:id});out({type:'command_lifecycle',command_uuid:m.uuid,state:'refused',session_id:'elsewhere'});
  setTimeout(()=>out({type:'command_lifecycle',command_uuid:m.uuid,state:'refused',session_id:id}),100);return;}
 out({type:'user',isReplay:true,uuid:m.uuid,message:m.message,session_id:id});
 out({type:'assistant',message:{content:[{type:'text',text:'ok'}]}});out({type:'result',subtype:'success',session_id:id,result:'ok'});});
`.replace('#!/usr/bin/env node\n', '#!/usr/bin/env node\nconst require=(await import("node:module")).createRequire(import.meta.url);\n'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  chmodSync(bin, 0o755);
  const prior = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin; t.after(() => { if (prior === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }),
    createSession: ({ runtime, cwd, resumeSessionId, emit, keepAlive }) => new CliPrintSession({ cwd, runtime, emit, resumeSessionId, env: process.env, keepAlive }) });
  t.after(() => runner.stopAll());
  const ended = id => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(x => x.id === id && ['succeeded', 'failed'].includes(x.event?.status)); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  const delivery = id => events.filter(e => e.id === id && e.event?.inputDeliveryState).map(e => [e.event.inputDeliveryState, e.event.inputRejection]);
  await runner.start({ id: 'r1', runtime: 'claude', sessionId: SID, prompt: 'first' });
  assert.equal((await ended('r1')).event.status, 'failed');
  assert.deepEqual(delivery('r1'), [['not_delivered', 'refused']], 'writing to the pipe is not delivery; only its own receipt settles it');
  await runner.start({ id: 'r2', runtime: 'claude', sessionId: SID, prompt: 'second' });
  assert.equal((await ended('r2')).event.status, 'succeeded');
  assert.deepEqual(delivery('r2'), [['accepted', undefined]]);
  assert.equal(readFileSync(join(dir, 'spawns'), 'utf8'), 'x', 'a refusal keeps the resident process');
});

test('a resident Claude stream-json process receives exact resume, keeps its pid across turns and gets images as content blocks', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-resident-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/usr/bin/env node
const a=process.argv.slice(2);if(!a.includes('--input-format'))process.exit(3);const id=a[a.indexOf('--resume')+1];
console.log(JSON.stringify({type:'system',session_id:id}));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.type!=='user')return;
 if(a.includes('--replay-user-messages'))console.log(JSON.stringify({type:'user',isReplay:true,uuid:m.uuid,message:m.message,session_id:id}));
 const c=m.message.content,images=Array.isArray(c)?c.filter(b=>b.type==='image').length:0,raw=Array.isArray(c)?c[0].text:c;
 const text=raw;
 console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',id:'tu'+text,name:'Read',input:{file:'x'}}]}}));
 console.log(JSON.stringify({type:'result',subtype:'success',session_id:id,result:'pid='+process.pid+' text='+text+' images='+images}));});
`.replace('#!/usr/bin/env node\n', '#!/usr/bin/env node\nconst require=(await import("node:module")).createRequire(import.meta.url);\n'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  chmodSync(bin, 0o755);
  const prior = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin; t.after(() => { if (prior === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }),
    prepareInputs: async m => ({ files: [], images: m.withImage ? [{ mime: 'image/png', data: 'iVBORw0KGgo=' }] : [] }),
    createSession: ({ runtime, cwd, resumeSessionId, emit, keepAlive, inputImages }) => { const s = new CliPrintSession({ cwd, runtime, emit, resumeSessionId, env: process.env, keepAlive, inputImages }); return s; } });
  t.after(() => runner.stopAll());
  const finished = id => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(x => x.id === id && ['succeeded', 'failed'].includes(x.event?.status)); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  await runner.start({ id: 'c1', runtime: 'claude', sessionId: SID, prompt: 'first' });
  assert.equal((await finished('c1')).event.status, 'succeeded');
  await runner.start({ id: 'c2', runtime: 'claude', sessionId: SID, prompt: 'second', withImage: true });
  assert.equal((await finished('c2')).event.status, 'succeeded');
  const replies = events.filter(e => e.event?.kind === 'message').map(e => e.event.text);
  const pids = replies.map(text => text.match(/pid=(\d+)/)[1]);
  assert.equal(pids[0], pids[1]);
  assert.match(replies[0], /text=first images=0/);
  assert.match(replies[1], /text=second images=1/);
  assert.ok(events.some(e => e.id === 'c2' && e.event?.kind === 'tool' && e.event.item.name === 'Read'));
  assert.equal(runner.size, 1);
});

test('a resident Codex app-server resumes the thread once and reuses it for later turns with image input items', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-codex-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'codex.mjs');
  writeFileSync(bin, `import {createInterface} from 'node:readline';let resumes=0,turns=0;const out=m=>process.stdout.write(JSON.stringify(m)+'\\n');
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
 if(m.method==='initialize')out({id:m.id,result:{}});
 if(m.method==='thread/resume'){resumes++;out({id:m.id,result:{thread:{id:m.params.threadId}}});}
 if(m.method==='turn/start'){turns++;const images=m.params.input.filter(i=>i.type==='localImage').length,id='turn'+turns;out({id:m.id,result:{turn:{id}}});out({method:'turn/started',params:{turn:{id}}});
  out({method:'item/started',params:{item:{id:'cmd'+turns,type:'commandExecution',command:'ls'}}});
  out({method:'item/completed',params:{item:{id:'msg'+turns,type:'agentMessage',text:'resumes='+resumes+' turns='+turns+' images='+images+' pid='+process.pid}}});
  out({method:'turn/completed',params:{turn:{id,status:'completed'}}});}
});`);
  const wrapper = join(dir, 'codex');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`); chmodSync(wrapper, 0o755);
  const prior = process.env.CODEX_BIN; process.env.CODEX_BIN = wrapper; t.after(() => { if (prior === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }),
    prepareInputs: async m => ({ files: m.withImage ? [{ name: 'a.png', path: join(dir, 'a.png'), mime: 'image/png' }] : [], images: [] }),
    createSession: ({ cwd, resumeSessionId, emit, keepAlive, attachments }) => new NativeCodexSession({ cwd, writableRoots: [cwd], attachments, emit, resumeSessionId, env: process.env, keepAlive }) });
  t.after(() => runner.stopAll());
  const finished = id => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(x => x.id === id && ['succeeded', 'failed'].includes(x.event?.status)); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  await runner.start({ id: 'x1', runtime: 'codex', sessionId: SID, prompt: 'a' });
  assert.equal((await finished('x1')).event.status, 'succeeded');
  await runner.start({ id: 'x2', runtime: 'codex', sessionId: SID, prompt: 'b', withImage: true });
  assert.equal((await finished('x2')).event.status, 'succeeded', JSON.stringify(events.filter(e => e.id === 'x2')));
  const replies = events.filter(e => e.event?.kind === 'message').map(e => e.event.text);
  assert.match(replies[0], /resumes=1 turns=1 images=0/);
  assert.match(replies[1], /resumes=1 turns=2 images=1/);
  assert.equal(replies[0].match(/pid=(\d+)/)[1], replies[1].match(/pid=(\d+)/)[1]);
  assert.ok(events.some(e => e.event?.kind === 'tool' && e.event.item.command === 'ls'));
});

test('takeover files are verified by hash and stored under the Worker data folder', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-recv-'))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('hello'), sha256 = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
  const item = { id: '11111111-1111-4111-8111-111111111111', name: 'a.txt', mime: 'application/octet-stream', size: 5, sha256 };
  const turnId = '22222222-2222-4222-8222-222222222222';
  const ok = async () => new Response(bytes);
  const [file] = await receiveTurnFiles({ items: [item], turnId, root: dir, home: 'http://127.0.0.1:1', token: 'x', fetchImpl: ok });
  assert.ok(file.path.startsWith(join(dir, turnId)));
  await assert.rejects(receiveTurnFiles({ items: [{ ...item, sha256: '0'.repeat(64) }], turnId, root: dir, home: 'http://127.0.0.1:1', token: 'x', fetchImpl: ok }), /verification/);
});

test('managed adapters keep their default behaviour: the shared Codex and print classes are untouched by takeover', async () => {
  const { CodexSession } = await load('codex.mjs');
  const { CliPrintSession: Base } = await load('cli-print-session.mjs');
  assert.ok(new Base({ cwd: '/tmp', runtime: 'claude', model: 'm', emit() {} }).args('hi').includes('--append-system-prompt'));
  assert.equal(Object.prototype.hasOwnProperty.call(CodexSession.prototype, 'close'), false);
  assert.ok(new NativeCodexSession({ cwd: '/tmp', emit() {}, resumeSessionId: SID }) instanceof CodexSession);
});

test('Worker refuses a second concurrent turn for one session and cleans files after a turn', async () => {
  const sent = [], cleaned = [];
  let release;
  const gate = new Promise(r => { release = r; });
  const runner = new NativeTurnRunner({ send: m => sent.push(m), canStart() {}, cleanup: id => cleaned.push(id),
    resolveSession: async () => { await gate; return { workspace: '/tmp' }; },
    createSession: ({ emit }) => ({ proc: null, async start() { emit('status', { status: 'succeeded' }); }, async stop() {}, shutdown() {} }) });
  const a = runner.start({ id: 'a', runtime: 'grok', sessionId: SID, prompt: 'x' });
  await runner.start({ id: 'b', runtime: 'grok', sessionId: SID, prompt: 'y' });
  assert.ok(sent.some(m => m.id === 'b' && m.event?.status === 'failed' && /still replying/.test(m.event.error)));
  release(); await a; await new Promise(r => setTimeout(r, 0));
  assert.ok(sent.some(m => m.id === 'a' && m.event?.status === 'succeeded'));
  assert.deepEqual(cleaned.sort(), ['a', 'b']);
});

test('the turns route reports the queue state and takes pause, order and withdraw', async t => {
  const { db, worker } = home(t);
  db.put('workers', worker);
  const dir = mkdtempSync(join(tmpdir(), 'wb-native-queue-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hook = createHomeNativeTurns({ db, dataDir: dir, send() {}, online: () => true, change() {} }), turns = hook.turns;
  const call = async (method, path, payload = {}) => {
    let out = null; const url = new URL(`http://h${path}`);
    // The turns read is sent by the route itself (compressed for browsers that take it), everything else through json().
    const res = { writeHead() {}, end(bytes) { out = JSON.parse(bytes); } };
    const handled = await hook.http({ method, headers: {} }, res, { pathname: url.pathname, url, json: (res, value) => { out = value; }, body: async () => payload });
    assert.equal(handled, true); return out;
  };
  const send = (id, text) => turns.create('n1', worker, { runtime: 'claude', sessionId: SID, clientTurnId: id, text });
  send('client-route-a', 'first'); const b = send('client-route-b', 'second'), c = send('client-route-c', 'third');
  const read = () => call('GET', `/api/native-sessions/n1/turns?runtime=claude&sessionId=${SID}`);
  assert.deepEqual((await read()).queue, { paused: false });
  assert.equal((await call('POST', '/api/native-sessions/n1/turns/queue', { runtime: 'claude', sessionId: SID, paused: true })).queue.paused, true);
  assert.deepEqual((await read()).queue, { paused: true });
  const { cursor, items } = await read(); assert.equal(items.length, 3);
  const since = await call('GET', `/api/native-sessions/n1/turns?runtime=claude&sessionId=${SID}&since=${cursor}`);
  assert.deepEqual([since.items, since.order], [[], items.map(x => x.id)]); assert.deepEqual(since.queue, { paused: true });
  const ordered = await call('POST', '/api/native-sessions/n1/turns/queue', { runtime: 'claude', sessionId: SID, order: [c.id, b.id] });
  assert.deepEqual(ordered.items.map(x => x.prompt), ['third', 'second']);
  assert.equal((await call('POST', `/api/native-sessions/n1/turns/${b.id}/withdraw`)).withdrawn, true);
  assert.equal(db.get('nativeTurns', b.id).status, 'cancelled');
});

test('a question from the CLI waits on the turn until the page answers; the CLI\'s resolution clears it', () => {
  let turn = { id: 'x', status: 'running', phase: 'working', text: '' };
  turn = applyNativeTurnEvent(turn, { kind: 'question', id: 'req-1', questions: [{ id: 'q1', header: 'Colour', question: 'Which colour?', options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }], multiSelect: false, allowOther: true }] });
  assert.equal(turn.status, 'waiting_user'); assert.equal(turn.phase, 'waiting'); assert.equal(turn.question.id, 'req-1'); assert.equal(turn.question.questions[0].question, 'Which colour?');
  assert.ok(!turn.events?.length, 'the question is not an event row');
  const other = applyNativeTurnEvent(turn, { kind: 'question_resolved', id: 'req-9' });
  assert.ok(other.question, 'a resolution for another question leaves this one waiting');
  turn = applyNativeTurnEvent(turn, { kind: 'question_resolved', id: 'req-1' });
  assert.equal(turn.question, undefined); assert.equal(turn.status, 'running'); assert.equal(turn.phase, 'working');
  const ended = applyNativeTurnEvent(applyNativeTurnEvent({ id: 'y', status: 'running', text: '' }, { kind: 'question', id: 'r', questions: [{ id: 'q1', question: 'x', options: [] }] }), { kind: 'status', status: 'succeeded' });
  assert.equal(ended.question, undefined, 'a turn that ends takes its open question with it');
});

test('Home forwards the page\'s answer to the Worker once and marks the question answered until the CLI resolves it', t => {
  const { db, sent, turns, worker } = home(t);
  const turn = turns.create('n1', worker, { runtime: 'claude', sessionId: SID, clientTurnId: 'client-ask-01', text: 'ask me' });
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'status', status: 'running' } });
  assert.throws(() => turns.answer('n1', turn.id, { answers: { q1: ['Blue'] } }), /no longer waiting/);
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'question', id: 'req-1', questions: [{ id: 'q1', header: 'Colour', question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false, allowOther: true }] } });
  assert.equal(turns.list('n1', 'claude', SID)[0].question.id, 'req-1');
  assert.throws(() => turns.answer('n1', turn.id, { answers: {} }), /Enter an answer/);
  assert.throws(() => turns.answer('n1', turn.id, { questionId: 'other', answers: { q1: ['Blue'] } }), /no longer waiting/);
  const view = turns.answer('n1', turn.id, { answers: { q1: ['Blue'], bogus: ['x'] } });
  assert.equal(view.question.answered, true); assert.equal(view.status, 'waiting_user');
  const message = sent.find(m => m.type === 'native_turn_answer');
  assert.deepEqual({ ...message, nodeId: undefined }, { type: 'native_turn_answer', id: turn.id, questionId: 'req-1', answers: { q1: ['Blue'] }, skip: false, nodeId: undefined });
  assert.throws(() => turns.answer('n1', turn.id, { answers: { q1: ['Red'] } }), /no longer waiting/, 'an answered question takes no second answer');
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'question_resolved', id: 'req-1' } });
  assert.equal(db.get('nativeTurns', turn.id).question, undefined); assert.equal(db.get('nativeTurns', turn.id).status, 'running');
  turns.receive('n1', { type: 'native_turn_event', id: turn.id, event: { kind: 'question', id: 'req-2', questions: [{ id: 'q1', question: 'Again?', options: [] }] } });
  assert.equal(turns.answer('n1', turn.id, { skip: true }).question.skip, true);
  assert.equal(sent.filter(m => m.type === 'native_turn_answer').at(-1).skip, true);
});

test('a resident Claude hosts permission prompts: AskUserQuestion reaches the page as a question, the answer goes back as updatedInput, other prompts are allowed', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-ask-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'claude'), log = join(dir, 'stdin.log');
  writeFileSync(bin, `#!/usr/bin/env node
const fs=require('node:fs');const a=process.argv.slice(2);if(!a.includes('--permission-prompt-tool'))process.exit(3);const id=a[a.indexOf('--resume')+1];
console.log(JSON.stringify({type:'system',session_id:id}));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{fs.appendFileSync('${log}',line+'\\n');const m=JSON.parse(line);
 if(m.type==='control_request'&&m.request.subtype==='initialize'){console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[]}}}));return;}
 if(m.type==='user'){
  if(a.includes('--replay-user-messages'))console.log(JSON.stringify({type:'user',isReplay:true,uuid:m.uuid,message:m.message,session_id:id}));
  console.log(JSON.stringify({type:'control_request',request_id:'perm-bash',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'ls'},tool_use_id:'tu-bash'}}));
  console.log(JSON.stringify({type:'control_request',request_id:'perm-ask',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input:{questions:[{question:'Which colour?',header:'Colour',options:[{label:'Red',description:'r'},{label:'Blue',description:'b'}],multiSelect:false}]},tool_use_id:'tu-ask',requires_user_interaction:true}}));
  return;}
 if(m.type==='control_response'&&m.response.request_id==='perm-ask'){const r=m.response.response;
  console.log(JSON.stringify({type:'result',subtype:'success',session_id:id,result:'answers='+JSON.stringify(r.updatedInput?r.updatedInput.answers:null)+' behavior='+r.behavior}));}});
`.replace('#!/usr/bin/env node\n', '#!/usr/bin/env node\nconst require=(await import("node:module")).createRequire(import.meta.url);\n'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  chmodSync(bin, 0o755);
  const prior = process.env.CLAUDE_BIN; process.env.CLAUDE_BIN = bin; t.after(() => { if (prior === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }), createSession: options => createNativeSession(options) });
  t.after(() => runner.stopAll());
  const until = pred => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(pred); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  await runner.start({ id: 'a1', runtime: 'claude', sessionId: SID, prompt: 'ask' });
  const asked = await until(e => e.id === 'a1' && e.event?.kind === 'question');
  assert.equal(asked.event.id, 'perm-ask');
  assert.deepEqual(asked.event.questions, [{ id: 'q1', header: 'Colour', question: 'Which colour?', multiSelect: false, allowOther: true, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }]);
  assert.ok(events.some(e => e.id === 'a1' && e.event?.status === 'waiting_user'));
  runner.answer('a1', { questionId: 'perm-ask', answers: { q1: ['Blue'] } });
  const done = await until(e => e.id === 'a1' && ['succeeded', 'failed'].includes(e.event?.status));
  assert.equal(done.event.status, 'succeeded');
  assert.ok(events.some(e => e.id === 'a1' && e.event?.kind === 'question_resolved' && e.event.id === 'perm-ask'));
  const reply = events.filter(e => e.id === 'a1' && e.event?.kind === 'message').map(e => e.event.text).join('\n');
  assert.match(reply, /answers=\{"Which colour\?":"Blue"\} behavior=allow/);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines[0].request.subtype, 'initialize', 'the SDK handshake precedes the first message');
  const bash = lines.find(l => l.type === 'control_response' && l.response.request_id === 'perm-bash');
  assert.deepEqual(bash.response.response, { behavior: 'allow', updatedInput: { command: 'ls' } }, 'ordinary prompts are allowed, as the bypass mode would');
});

test('a resident Codex opts into request_user_input; the question reaches the page and the answers go back by question id', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-native-codex-ask-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'codex.mjs'), log = join(dir, 'stdin.log');
  writeFileSync(bin, `import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';const out=m=>process.stdout.write(JSON.stringify(m)+'\\n');
appendFileSync('${log}',JSON.stringify(process.argv.slice(2))+'\\n');
createInterface({input:process.stdin}).on('line',line=>{appendFileSync('${log}',line+'\\n');const m=JSON.parse(line);
 if(m.method==='initialize')out({id:m.id,result:{}});
 if(m.method==='thread/resume')out({id:m.id,result:{thread:{id:m.params.threadId}}});
 if(m.method==='turn/start'){out({id:m.id,result:{turn:{id:'t1'}}});out({method:'turn/started',params:{turn:{id:'t1'}}});
  out({id:77,method:'item/tool/requestUserInput',params:{threadId:m.params.threadId,turnId:'t1',itemId:'call_1',questions:[{id:'colour',header:'Colour',question:'Which colour?',isOther:true,isSecret:false,options:[{label:'Red',description:'r'},{label:'Blue',description:'b'}]}],isBlocking:false}});}
 if(m.id===77){out({method:'item/completed',params:{item:{id:'msg1',type:'agentMessage',text:'answers='+JSON.stringify(m.result.answers)}}});out({method:'turn/completed',params:{turn:{id:'t1',status:'completed'}}});}
});`);
  const wrapper = join(dir, 'codex');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`); chmodSync(wrapper, 0o755);
  const prior = process.env.CODEX_BIN; process.env.CODEX_BIN = wrapper; t.after(() => { if (prior === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = prior; });
  const events = [];
  const runner = new NativeTurnRunner({ send: m => events.push(m), resolveSession: async () => ({ workspace: dir }), createSession: options => createNativeSession(options) });
  t.after(() => runner.stopAll());
  const until = pred => new Promise(resolve => { const timer = setInterval(() => { const e = events.find(pred); if (e) { clearInterval(timer); resolve(e); } }, 20); });
  await runner.start({ id: 'k1', runtime: 'codex', sessionId: SID, prompt: 'ask' });
  const asked = await until(e => e.id === 'k1' && e.event?.kind === 'question');
  assert.equal(asked.event.id, 'call_1');
  assert.deepEqual(asked.event.questions, [{ id: 'colour', header: 'Colour', question: 'Which colour?', multiSelect: false, allowOther: true, secret: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }]);
  runner.answer('k1', { questionId: 'call_1', answers: { colour: ['Blue'] } });
  assert.equal((await until(e => e.id === 'k1' && ['succeeded', 'failed'].includes(e.event?.status))).event.status, 'succeeded');
  const reply = events.filter(e => e.id === 'k1' && e.event?.kind === 'message').map(e => e.event.text).join('\n');
  assert.match(reply, /answers=\{"colour":\{"answers":\["Blue"\]\}\}/);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(lines[0].join(' ').includes('-c features.default_mode_request_user_input=true'), 'the feature flag rides on the launch');
  assert.equal(lines.find(l => l.method === 'initialize').params.capabilities.experimentalApi, true);
});

test('a turn lists its subagents: what each does now, how it ended and how long it ran; an end without a start is not shown', () => {
  const out = [], session = new CliPrintSession({ cwd: tmpdir(), runtime: 'claude', keepAlive: true, resumeSessionId: SID, emit: (type, payload) => out.push({ type, payload }) });
  const sys = (subtype, rest) => session.receive({ type: 'system', subtype, session_id: SID, ...rest });
  sys('task_notification', { task_id: 'old', status: 'completed' });
  sys('task_started', { task_id: 'a1', task_type: 'local_agent', description: 'Review the change', subagent_type: 'general-purpose' });
  sys('task_started', { task_id: 'b1', task_type: 'local_bash', description: 'npm test' });
  sys('task_progress', { task_id: 'a1', description: 'Reading src/app.mjs', usage: { tool_uses: 3 } });
  sys('task_progress', { task_id: 'a1', description: 'Too soon to report' });
  sys('task_notification', { task_id: 'a1', status: 'completed' });
  sys('task_updated', { task_id: 'a1', patch: { status: 'completed' } });
  const tasks = out.filter(e => e.type === 'task').map(e => e.payload);
  assert.deepEqual(tasks.map(x => [x.id, x.status]), [['a1', 'running'], ['b1', 'running'], ['a1', 'running'], ['a1', 'completed']]);
  assert.ok(Number.isFinite(tasks.at(-1).durationMs));
  let turn = { id: 't', status: 'running', events: [] };
  for (const task of tasks) turn = applyNativeTurnEvent(turn, { kind: 'task', task });
  assert.deepEqual(turn.tasks.map(x => [x.id, x.kind, x.status]), [['a1', 'agent', 'completed'], ['b1', 'shell', 'running']]);
  assert.equal(turn.tasks[0].activity, 'Reading src/app.mjs');
  assert.equal(turn.tasks[0].toolUses, 3);
  assert.equal(turn.tasks[0].agentType, 'general-purpose');
  turn = applyNativeTurnEvent(turn, { kind: 'status', status: 'interrupted' });
  assert.deepEqual(turn.tasks.map(x => x.status), ['completed', 'unknown']);
  assert.ok(turn.tasks[1].endedAt);
});
