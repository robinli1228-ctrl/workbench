// A message sent right after a reply that ended well goes to the device at once; in every other case Home first asks the
// device about the session's process, as before. The device itself turns away a message whose process or lease is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import WebSocket from 'ws';
import { Store } from '../src/store.mjs';
import { NATIVE_IDLE_MS } from '../src/native-turns.mjs';
import { createHomeNativeTurns } from '../src/native-turns-home.mjs';
import { createWorkerNativeTurns } from '../src/native-turns-worker.mjs';

const SID = '00000000-1111-4222-8333-444444444444', RUNTIME = 'claude', KEY = `n1/${RUNTIME}/${SID}`;
function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-send-direct-')), db = new Store(join(dir, 'home.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const state = { silent: 0, asked: 0, sent: [], online: true }; let n = 0;
  db.put('workers', { id: 'n1', capabilities: { nativeTurns: 3, nativeTakeoverRefresh: 1 } });
  const lease = () => db.get('nativeTakeovers', KEY)?.leaseId;
  const hook = createHomeNativeTurns({ db, dataDir: dir, send: (nodeId, m) => state.sent.push(m), online: () => state.online, change() {}, silentFor: () => state.silent,
    workerQuery: async (_, action) => { assert.equal(action, 'native_takeover_state'); state.asked++; return { runtime: RUNTIME, sessionId: SID, leaseId: lease(), activeIds: db.list('nativeTurns').filter(t => ['queued', 'starting', 'running'].includes(t.status)).map(t => t.id), processState: 'active', reusable: true }; } });
  const send = async () => {
    const before = state.asked, url = new URL('http://h/api/native-sessions/n1/turns'); let out;
    await hook.http({ method: 'POST', headers: {} }, {}, { pathname: url.pathname, url, json: (_, value) => { out = value; }, body: async () => ({ runtime: RUNTIME, sessionId: SID, allowAll: true, clientTurnId: `client-${String(++n).padStart(6, '0')}`, text: `message ${n}` }) });
    return { id: out.id, status: out.status, asked: state.asked - before, message: state.sent.filter(m => m.type === 'native_turn').at(-1) };
  };
  const event = (id, event) => hook.message('n1', { type: 'native_turn_event', id, event });
  /** The device takes the turn, reports its process and ends the reply. */
  const reply = (turn, end = { status: 'succeeded', resident: true }) => {
    hook.message('n1', { type: 'native_takeover_lease', leaseId: lease(), runtime: RUNTIME, sessionId: SID, projectId: 'x', workspace: '/xxxxx', status: 'active' });
    event(turn.id, { kind: 'status', status: 'running' }); event(turn.id, { kind: 'status', ...end });
  };
  return { db, state, hook, send, event, reply, lease };
}

test('after a reply that ended well the next message leaves at once, under the same lease', async t => {
  const h = home(t), first = await h.send(); assert.equal(first.asked, 0, 'no process yet, nothing to ask about'); h.reply(first);
  for (let i = 0; i < 3; i++) { const lease = h.lease(), next = await h.send(); assert.equal(next.asked, 0); assert.equal(next.status, 'queued'); assert.equal(next.message.leaseId, lease); assert.equal(next.message.id, next.id); h.reply(next); }
});

test('the device is asked first whenever the process may not stand any more', async t => {
  const cases = {
    'a failed reply': h => ({ end: { status: 'failed', resident: true } }),
    'a stopped reply': h => ({ end: { status: 'interrupted', resident: true } }),
    'a device not heard from': h => { h.state.silent = 21000; },
    'a lost connection': h => { h.hook.disconnected('n1'); h.hook.reconnected('n1', []); },
    'a new connection without a noticed loss': h => { h.hook.reconnected('n1', []); },
    'a process not confirmed running': h => { h.db.put('terminalSessions', { ...h.db.get('terminalSessions', h.lease()), processState: 'prepared' }); }
  };
  for (const [name, prepare] of Object.entries(cases)) await t.test(name, async t => {
    const h = home(t), end = name.endsWith('reply') ? prepare(h).end : undefined; h.reply(await h.send(), end); if (!end) prepare(h);
    assert.equal((await h.send()).asked, 1);
  });
  await t.test('a reply long ago: the idle process may be closing', async t => {
    const h = home(t); t.mock.timers.enable({ apis: ['Date'], now: Date.now() }); h.reply(await h.send());
    t.mock.timers.tick(NATIVE_IDLE_MS - 6 * 60000); const soon = await h.send(); assert.equal(soon.asked, 0); h.reply(soon);
    t.mock.timers.tick(NATIVE_IDLE_MS - 4 * 60000); assert.equal((await h.send()).asked, 1);
  });
  await t.test('a reply still running', async t => {
    const h = home(t); h.reply(await h.send()); const running = await h.send(); h.event(running.id, { kind: 'status', status: 'running' });
    const query = h.send(); assert.equal((await query).asked, 1);
  });
});

test('a process that ended is not asked about nor written to: the next message starts a new one', async t => {
  const h = home(t); h.reply(await h.send()); const old = h.lease();
  h.hook.message('n1', { type: 'native_takeover_closed', leaseId: old, runtime: RUNTIME, sessionId: SID, reason: 'exited' });
  const next = await h.send(); assert.equal(next.asked, 0); assert.notEqual(next.message.leaseId, old);
});

test('a message that met an ending process is sent again, once, to a new one', async t => {
  const closed = (h, leaseId) => h.hook.message('n1', { type: 'native_takeover_closed', leaseId, runtime: RUNTIME, sessionId: SID, reason: 'exited' });
  const deferred = (h, id) => h.event(id, { kind: 'status', status: 'deferred', deferReason: 'lease_ended', resident: false });
  const starts = h => h.state.sent.filter(m => m.type === 'native_turn'), read = async h => { const url = new URL(`http://h/api/native-sessions/n1/turns?runtime=${RUNTIME}&sessionId=${SID}`); let out; await h.hook.http({ method: 'GET', headers: {} }, { writeHead() {}, end(bytes) { out = JSON.parse(bytes); } }, { pathname: url.pathname, url }); return out.items; };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (const order of ['closed first', 'turned away first']) await t.test(order, async t => {
    const h = home(t); h.reply(await h.send()); const old = h.lease(), late = await h.send(), behind = await h.send(); assert.equal(late.message.leaseId, old); assert.equal(behind.status, 'waiting');
    if (order === 'closed first') { closed(h, old); assert.equal((await read(h)).at(-2).status, 'queued', 'the device has not answered for it yet'); await tick(); assert.equal(starts(h).length, 2); deferred(h, late.id); }
    else { deferred(h, late.id); await tick(); assert.equal(starts(h).length, 2, 'not before the old process is gone'); closed(h, old); }
    await tick(); await tick(); assert.equal(starts(h).length, 3); const again = starts(h).at(-1);
    assert.equal(again.id, late.id, 'the same message, ahead of the one behind it'); assert.notEqual(again.leaseId, old); h.reply({ id: late.id }); await tick();
    assert.deepEqual((await read(h)).map(x => x.status), ['succeeded', 'succeeded', 'queued']); assert.equal(starts(h).filter(m => m.id === late.id).length, 2);
  });
  const leaving = (h, id) => h.event(id, { kind: 'status', status: 'deferred', deferReason: 'device_leaving', resident: false });
  for (const order of ['closed first', 'turned away first']) await t.test(`a device about to restart (${order}): it waits for the next connection`, async t => {
    const h = home(t); h.reply(await h.send()); const old = h.lease(), late = await h.send(), behind = await h.send();
    if (order === 'closed first') { closed(h, old); leaving(h, late.id); } else { leaving(h, late.id); closed(h, old); }
    await tick(); assert.equal(starts(h).length, 2, 'not sent into the leaving device again'); h.hook.turns.capacityChanged('n1'); await tick(); assert.equal(starts(h).length, 2);
    h.state.online = false; h.hook.disconnected('n1'); assert.equal(h.db.get('nativeTurns', late.id).status, 'waiting');
    h.state.online = true; h.hook.reconnected('n1', []); await tick(); assert.deepEqual(starts(h).slice(2).map(m => m.id), [late.id]);
    h.reply({ id: late.id }); await tick(); assert.equal(starts(h).at(-1).id, behind.id);
  });
  await t.test('stopped by the user meanwhile: it ends, and the one behind it goes on', async t => {
    const h = home(t); h.reply(await h.send()); const old = h.lease(), late = await h.send(), behind = await h.send(); closed(h, old); h.hook.turns.stop('n1', late.id); deferred(h, late.id); await tick();
    assert.equal(h.db.get('nativeTurns', late.id).status, 'interrupted'); assert.ok(h.db.get('nativeTurns', late.id).endedAt); assert.deepEqual(starts(h).slice(2).map(m => m.id), [behind.id]);
  });
  await t.test('sent into a dead connection: it ends with the reason and is not sent again by itself', async t => {
    const h = home(t); h.reply(await h.send()); const lost = await h.send(); h.hook.disconnected('n1'); h.hook.reconnected('n1', []); await tick();
    const turn = h.db.get('nativeTurns', lost.id); assert.equal(turn.status, 'interrupted'); assert.ok(turn.endedAt); assert.match(turn.error, /check the session before sending it again/); assert.equal(starts(h).length, 2);
    const next = await h.send(); assert.equal(next.asked, 1); assert.equal(next.status, 'queued');
  });
  await t.test('not after the user ended the takeover', async t => {
    const h = home(t); h.reply(await h.send()); const old = h.lease(), late = await h.send(); h.hook.turns.release('n1', { runtime: RUNTIME, sessionId: SID }); deferred(h, late.id); closed(h, old); await tick();
    assert.equal(h.db.get('nativeTurns', late.id).status, 'cancelled'); assert.equal(starts(h).length, 2);
  });
  await t.test('nor when the device was about to restart as well, or the process had ended just before', async t => {
    const h = home(t); h.reply(await h.send()); const late = await h.send(); h.hook.turns.release('n1', { runtime: RUNTIME, sessionId: SID }); leaving(h, late.id); assert.equal(h.db.get('nativeTurns', late.id).status, 'cancelled');
    const k = home(t); k.reply(await k.send()); const other = await k.send(); closed(k, k.lease()); k.hook.turns.release('n1', { runtime: RUNTIME, sessionId: SID }); deferred(k, other.id); await tick();
    assert.equal(k.db.get('nativeTurns', other.id).status, 'interrupted'); assert.ok(k.state.sent.some(m => m.type === 'native_turn_stop' && m.id === other.id)); assert.equal(starts(k).length, 2);
  });
  await t.test('a device that never answers does not hold it for ever', async t => {
    const h = home(t); t.mock.timers.enable({ apis: ['Date'], now: Date.now() }); h.reply(await h.send()); await h.send(); closed(h, h.lease());
    t.mock.timers.tick(61000); assert.equal((await read(h)).at(-1).status, 'interrupted');
  });
});

test('the device turns away a message under a lease that has ended, without starting a CLI', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-send-direct-')), db = new Store(join(dir, 'worker.sqlite')), sent = [];
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const leaseId = '00000000-2222-4222-8333-444444444444'; let leaving = false;
  db.put('terminalSessions', { id: leaseId, kind: 'native-turn', nodeId: 'n1', runtime: RUNTIME, sessionId: SID, projectId: 'x', status: 'released' });
  const runner = createWorkerNativeTurns({ db, send: m => sent.push(m), data: dir, homeHttp: 'http://127.0.0.1:9', token: 'x', projectRoot: async path => path, isDisconnected: () => leaving, runtimes: () => [{ type: RUNTIME, available: true }], capacity: () => 2, occupiedSlots: () => 0, nodeId: 'n1' });
  runner.createSession = () => assert.fail('no CLI may start');
  const message = { id: 'turn-1', runtime: RUNTIME, sessionId: SID, prompt: 'x', leaseId, projectId: 'x' };
  await runner.start(message); assert.deepEqual(sent.map(m => [m.type, m.event?.status]), [['native_turn_event', 'failed']]); assert.match(sent[0].event.error, /no longer reusable/);
  sent.length = 0; await runner.start({ ...message, deferCapacity: true });
  assert.deepEqual(sent.map(m => [m.event?.status, m.event?.deferReason]), [['deferred', 'lease_ended']], 'a Home that can send it again gets it back'); assert.equal(runner.turns.size, 0);
  // Asked about a lease it never saw (the message for it was lost): nothing runs under it, so Home may start afresh.
  const unseen = '00000000-3333-4222-8333-444444444444', asked = id => runner.refresh({ runtime: RUNTIME, sessionId: SID, leaseId: id });
  assert.deepEqual([asked(unseen).processState, asked(unseen).activeIds], ['released', []]);
  db.put('terminalSessions', { id: unseen, nodeId: 'n1', projectId: 'x', status: 'released' }); assert.equal(asked(unseen).processState, 'released', 'also after a check noted it as released');
  db.put('terminalSessions', { id: unseen, kind: 'native-turn', nodeId: 'n1', runtime: RUNTIME, sessionId: 'another-session', projectId: 'x', status: 'active' }); assert.throws(() => asked(unseen), /does not match/); db.remove('terminalSessions', unseen);
  // While Home is away the end of a process waits behind the reports of the reply it gave.
  sent.length = 0; runner.suspend(); runner.event('turn-1', { kind: 'status', status: 'succeeded' }); runner.leases.rejected({ leaseId: unseen, runtime: RUNTIME, sessionId: SID });
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(sent, []); runner.resume({ confirming: true });
  assert.deepEqual(sent.map(m => m.type), ['native_turn_event', 'native_takeover_closed']); runner.confirm(runner.marked);
  // A Worker that is quitting answers as well.
  leaving = true; sent.length = 0; await runner.start({ ...message, deferCapacity: true }); assert.deepEqual(sent.map(m => m.event?.deferReason), ['device_leaving']); leaving = false;
  // The same while an idle process is on its way out.
  db.put('terminalSessions', { ...db.get('terminalSessions', leaseId), status: 'active' }); runner.resident.set(`${RUNTIME}/${SID}`, { session: {}, busy: null, closing: true, message });
  sent.length = 0; await runner.start({ ...message, deferCapacity: true }); assert.deepEqual(sent.map(m => m.event?.status), ['deferred']); runner.resident.clear();
});

test('a device that is back is registered before it gets the messages that waited', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-send-direct-')), db = new Store(join(dir, 'home.sqlite')), key = 'worker-key'; let server, ws;
  const until = async (done, what) => { for (const end = Date.now() + 15000; !await done(); await new Promise(r => setTimeout(r, 25))) if (Date.now() > end) throw Error(`timed out: ${what}`); };
  t.after(async () => { ws?.close(); if (server && server.exitCode === null) { server.kill('SIGTERM'); await until(() => server.exitCode !== null || server.signalCode !== null, 'exit'); } rmSync(dir, { recursive: true, force: true }); });
  db.put('nativeCatalogEntries', { id: 'entry-one', nodeId: 'n1', runtime: RUNTIME, sessionId: SID, title: 'xxxxx', status: 'ready', createdAt: new Date().toISOString() }); db.close();
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const { address, port } = socket.address(); await new Promise(r => socket.close(r));
  server = spawn(process.execPath, ['src/home.mjs'], { cwd: new URL('../', import.meta.url), env: { PATH: process.env.PATH, HOST: address, PORT: String(port), DATA_DIR: dir, WORKER_TOKEN: key, LANG: 'en' }, stdio: 'ignore' });
  const url = `http://${address}:${port}`; await until(() => fetch(`${url}/healthz`).then(r => r.ok, () => false), 'Home');
  const connect = async () => { const got = []; ws = new WebSocket(`${url.replace('http', 'ws')}/worker`, { headers: { Authorization: `Bearer ${key}` } }); ws.on('message', raw => { const m = JSON.parse(raw); got.push(m);
      if (m.type === 'query') ws.send(JSON.stringify({ type: 'reply', id: m.id, result: m.action === 'native_takeover_state' ? { ...m.path, activeIds: got.filter(x => x.type === 'native_turn').map(x => x.id), processState: 'prepared' } : {} })); });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'register', nativeTurns: [], node: { id: 'n1', name: 'xxxxx', platform: 'linux', runtimes: [{ type: RUNTIME, available: true }], capabilities: { nativeTurns: 3, nativeControls: 1, nativeTakeoverRefresh: 1, nativeSessionOwnership: 1 } } })); await until(() => got.some(m => m.type === 'registered'), 'registration'); return got; };
  const post = body => fetch(`${url}/api/native-sessions/n1/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtime: RUNTIME, sessionId: SID, allowAll: true, ...body }) }).then(r => r.json());
  const first = await connect(), sent = await post({ clientTurnId: 'client-000001', text: 'hello' }), waits = await post({ clientTurnId: 'client-000002', control: 'compact' });
  assert.deepEqual([sent.status, waits.status], ['queued', 'waiting'], JSON.stringify([sent, waits])); await until(() => first.some(m => m.type === 'native_turn'), 'the first message');
  ws.close(); await until(async () => !(await (await fetch(`${url}/api/state`)).json()).workers.find(w => w.id === 'n1').online, 'the disconnect');
  const back = await connect(); await until(() => back.some(m => m.type === 'native_turn'), 'the message that waited');
  const order = back.filter(m => ['registered', 'native_turn'].includes(m.type)); assert.deepEqual(order.map(m => m.id || m.type), ['registered', waits.id]);
});
