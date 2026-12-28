// Home's slow operations: reads that grew with the whole history now read only what they need, with the same results.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = name => import(pathToFileURL(join(root, 'src', name)).href);
const { Store } = await load('store.mjs');
const { buildRunContext, contextMessages } = await load('run-context.mjs');
const { conversationView } = await load('group-conversations.mjs');
const { reviewView } = await load('collaboration-sessions.mjs');
const { waitDependencies } = await load('coordination-wait.mjs');
const { settleMergedTasks } = await load('role-steering.mjs');
const { SourceSync } = await load('source-sync.mjs');
const { checkManifest, compareEntry, entryEqual, manifestDigest, DIRECTORY_SYNC_CAPTURE_POLICY } = await load('source-sync-manifest.mjs');

const open = t => { const db = new Store(':memory:'); t.after(() => db.close()); return db; };
const ids = list => list.map(item => item.id);
/** The SQL a call runs, with SQLite's plan for each statement. */
function plans(db, call) {
  const prepare = db.db.prepare, seen = []; db.db.prepare = sql => { seen.push(sql); return prepare.call(db.db, sql); };
  try { call(); } finally { db.db.prepare = prepare; }
  return seen.filter(sql => sql.startsWith('SELECT')).map(sql => ({ sql, plan: db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill('x')).map(row => row.detail).join(' | ') }));
}

test('reading a kind in order never sorts whole rows, and sorts stay in memory', t => {
  const db = open(t);
  assert.equal(db.db.prepare('PRAGMA temp_store').get().temp_store, 2);
  for (const [name, call, index] of [
    ['list', () => db.list('runs'), 'records_kind'],
    ['waiting for a discussion', () => db.tasksWaitingForDiscussion(), 'records_discussion_waits'],
    ['calls made from a call', () => db.childRequests(['a']), 'records_request_parent'],
    ['one chat', () => db.conversationMessages('p', 'c', { about: 'file' }), 'records_organizer_room']
  ]) for (const { sql, plan } of plans(db, call)) {
    assert.match(plan, new RegExp(`${index}\\b`), `${name}: ${sql} -> ${plan}`); assert.doesNotMatch(plan, /SCAN records(?! USING INDEX)/, `${name}: ${plan}`);
    if (name === 'list') assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
  }
});

test('tasks waiting for a discussion are found by status and by an open wait, in order', t => {
  const db = open(t);
  db.put('tasks', { id: 'z', status: 'waiting_discussion' }); db.put('tasks', { id: 'other', status: 'ready' });
  db.put('tasks', { id: 'a', status: 'in_progress', discussionWait: { questionId: 'q' } }); db.put('tasks', { id: 'over', status: 'cancelled', discussionWait: { questionId: 'q' } });
  assert.deepEqual(ids(db.tasksWaitingForDiscussion()), ['z', 'a']);
  db.put('tasks', { ...db.get('tasks', 'z'), status: 'ready' }); assert.deepEqual(ids(db.tasksWaitingForDiscussion()), ['a']);
});

test('one chat is read by itself: older messages without a chat, the starting message, marks and hidden messages', t => {
  const db = open(t), P = 'p', C = 'c', put = (id, more) => db.put('roomMessages', { id, projectId: P, sender: 'human', text: id, createdAt: new Date(Date.UTC(2026, 0, 1)).toISOString(), ...more });
  put('old'); put('own', { conversationId: P }); put('m1', { conversationId: C }); put('sum', { conversationId: C, kind: 'summary' }); put('m2', { conversationId: C, about: 'file' });
  put('elsewhere', { conversationId: 'd' }); put('foreign', { projectId: 'q', conversationId: C }); put('m3', { conversationId: C, visibility: 'internal' });
  const before = chat => db.listProject('roomMessages', P).filter(m => (m.conversationId || m.projectId) === chat && m.kind !== 'summary');
  for (const chat of [P, C, 'd', 'none']) assert.deepEqual(db.conversationMessages(P, chat), before(chat), chat);
  assert.deepEqual(ids(db.conversationMessages(P, C, { from: 'm2' })), ['m2', 'm3']);
  assert.deepEqual(ids(db.conversationMessages(P, C, { from: 'gone' })), ['m1', 'm2', 'm3'], 'an unknown start reads the whole chat');
  assert.deepEqual(ids(db.conversationMessages(P, C, { from: 'elsewhere' })), ['m1', 'm2', 'm3'], 'another chat\'s message is no start');
  assert.deepEqual(ids(db.conversationMessages(P, C, { about: 'file' })), ['m2']);
  const view = conversationView(db, { projectId: P, conversationId: C });
  assert.deepEqual(ids(view.conversationMessages(P, C)), ['m1', 'm2', 'm3']); assert.deepEqual(view.conversationMessages(P, 'd'), [], 'a turn reads no other chat');
});

test('a role in an independent review does not get the other reviewer\'s words from the chat read', t => {
  const db = open(t), P = 'p';
  db.put('collaborationSessions', { id: 's', projectId: P, type: 'independent-review', status: 'open', participants: [{ roleId: 'a', reviewer: true }, { roleId: 'b', reviewer: true }] });
  for (const id of ['a', 'b']) db.put('runs', { id: `run-${id}`, projectId: P, roleId: id, collaborationSessionId: 's', status: 'succeeded' });
  const say = (id, more) => db.put('roomMessages', { id, projectId: P, text: id, createdAt: '2026-01-01T00:00:00.000Z', ...more });
  say('ask', { sender: 'human' }); say('from-a', { sender: 'agent', roleId: 'a', runId: 'run-a', collaborationSessionId: 's' }); say('from-b', { sender: 'agent', roleId: 'b', runId: 'run-b', collaborationSessionId: 's' });
  const view = conversationView(reviewView(db, { projectId: P, roleId: 'a' }), { projectId: P });
  assert.equal(view.reviewGuarded, true, 'the review is protected');
  assert.deepEqual(view.conversationMessages(P, P), view.listProject('roomMessages', P)); assert.deepEqual(ids(view.conversationMessages(P, P)), ['ask', 'from-a']);
});

test('a turn gets the same context whether the chat is read whole or from the organizer\'s last message', t => {
  const db = open(t), P = 'p';
  for (let i = 0; i < 150; i++) db.put('roomMessages', { id: `m${i}`, projectId: P, sender: i % 3 ? 'agent' : 'human', senderName: 'x', text: `${i} `.repeat(i % 40 + 1), createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() });
  const packet = (messages, covered) => buildRunContext({ run: { id: 'r', sourceMessageId: 'm149' }, task: { prompt: 'go' }, conversation: { version: 'v', coveredThroughMessageId: covered, recentSummary: 's' }, messages });
  const all = db.listProject('roomMessages', P);
  for (const covered of ['m0', 'm120', 'm149', 'gone', null]) {
    const read = db.conversationMessages(P, P, { from: covered }), expected = packet(all, covered); assert.deepEqual(packet(read, covered), expected, String(covered));
    let texts = 0; const listed = contextMessages(db.listConversation(P, P, { from: covered }), { covered, sourceMessageId: 'm149' }, id => { texts++; return db.get('roomMessages', id); });
    assert.deepEqual(packet(listed, covered), expected, `${covered}, only the quoted texts read`); assert.ok(texts <= 100, `${texts} texts`);
  }
  assert.equal(db.conversationMessages(P, P, { from: 'm120' }).length, 30, 'the summarised part is not read');
});

test('a wait finds the calls made from it and from the turns it continues', t => {
  const db = open(t), call = (id, more) => db.put('coordinationRequests', { id, projectId: 'p', targetRoleId: 'a', status: 'queued', ...more });
  call('first', { continuationRequestId: 'second', status: 'succeeded' }); call('second', { continuationOf: 'first', parentRequestId: 'first', status: 'running' });
  call('c2', { parentRequestId: 'second', targetRoleId: 'b' }); call('c1', { parentRequestId: 'first', targetRoleId: 'c' }); call('done', { parentRequestId: 'first', status: 'succeeded' });
  call('steer', { parentRequestId: 'second', roleSteer: { byRole: 'x' }, mergedIntoRunId: 'r' }); call('stranger', { parentRequestId: 'else' });
  assert.deepEqual(ids(waitDependencies(db, db.get('coordinationRequests', 'second'))), ['c2', 'c1']);
  assert.deepEqual(ids(db.childRequests(['first'])), ['second', 'c1', 'done']); assert.deepEqual(db.childRequests([]), []);
});

test('messages added to a turn are found by that turn, not among every task', t => {
  const db = open(t), run = { id: 'r', status: 'failed', error: 'stopped' };
  db.put('tasks', { id: 'waits', projectId: 'p', status: 'ready', origin: 'chat', supplementing: { runId: 'r' } }); db.put('tasks', { id: 'other', projectId: 'p', status: 'ready', supplementing: { runId: 'x' } });
  db.put('tasks', { id: 'merged', projectId: 'p', status: 'completed', mergedIntoRunId: 'r' }); db.put('tasks', { id: 'plain', projectId: 'p', status: 'completed' });
  for (const { sql, plan } of plans(db, () => settleMergedTasks(db, run)).filter(x => /kind='tasks'/.test(x.sql))) assert.match(plan, /records_task_(merged|supplement)/, sql);
  assert.equal(db.get('tasks', 'waits').supplementing, undefined); assert.equal(db.get('tasks', 'other').supplementing.runId, 'x');
  assert.deepEqual([db.get('tasks', 'merged').status, db.get('tasks', 'merged').error, db.get('tasks', 'plain').status], ['blocked', 'stopped', 'completed']);
});

const hash = text => createHash('sha256').update(text).digest('hex'), file = text => ({ hash: hash(text), size: text.length, executable: false });
const policy = { sharedDocs: false, excludeRoots: [] };

test('checking a file list again accepts and refuses exactly what it did the first time', () => {
  const entries = { 'b/two.txt': file('2'), 'a/one.txt': file('1'), 'gone.txt': null };
  const digest = hash(JSON.stringify(Object.keys(entries).sort().map(path => [path, entries[path] && [entries[path].hash, entries[path].size, entries[path].executable]])));
  for (let i = 0; i < 2; i++) {
    assert.equal(manifestDigest(entries, policy), digest); assert.deepEqual(checkManifest(entries, policy), ['a/one.txt', 'b/two.txt', 'gone.txt']);
    assert.throws(() => manifestDigest({ 'A/x.txt': file('1'), 'a/X.txt': file('2') }, policy), { code: 'path_collision' });
    assert.throws(() => manifestDigest({ 'a/b': file('1'), 'a/b/c/d.txt': file('2'), 'a/a.txt': file('3') }, policy), { code: 'path_collision' });
    assert.doesNotThrow(() => manifestDigest({ 'a/b': null, 'a/b/c.txt': file('2') }, policy), 'a deleted file is no parent');
    assert.throws(() => manifestDigest({ '../x': file('1') }, policy), { code: 'unsafe_path' });
    assert.throws(() => manifestDigest({ 'a/one.txt': { ...file('1'), hash: 'x' } }, policy), { code: 'invalid_entry' }, 'a known path does not excuse its entry');
    assert.throws(() => manifestDigest({ 'a/one.txt': file('1') }, { ...policy, excludeRoots: ['a'] }), { code: 'unsafe_path' }, 'accepted under one policy only');
  }
  assert.throws(() => manifestDigest(null), { code: 'invalid_manifest' });
  // More paths than are remembered: the result stays the same.
  const many = Object.fromEntries(Array.from({ length: 60000 }, (_, i) => [`d${i % 50}/f${i}.txt`, file('x')])); assert.equal(manifestDigest(many, policy), manifestDigest(many, policy)); assert.equal(manifestDigest(entries, policy), digest);
});

test('comparing entries still refuses an invalid one on any side', () => {
  const good = file('1'), other = file('2'), bad = { ...good, size: -1 };
  assert.deepEqual([[good, good, good], [good, good, other], [good, other, good], [good, other, null], [null, null, null], [null, good, { ...good }]].map(x => compareEntry(...x)), ['equal', 'apply', 'retain', 'conflict', 'equal', 'equal']);
  for (const args of [[bad, good, good], [good, bad, good], [good, good, bad], [bad, bad, bad], [undefined, good, good], [good, undefined, good], [good, good, undefined], [null, bad, null]]) assert.throws(() => compareEntry(...args), { code: 'invalid_entry' });
  for (const args of [[bad, bad], [good, bad], [bad, good], [undefined, undefined], [null, undefined], [null, bad]]) assert.throws(() => entryEqual(...args), { code: 'invalid_entry' });
  assert.equal(entryEqual(good, { ...good }), true); assert.equal(entryEqual(good, null), false); assert.equal(entryEqual(null, null), true); assert.equal(entryEqual(good, { ...good, executable: true }), false);
});

test('an automatic sync that finds nothing new writes no file list again; a change is written', t => {
  const db = open(t), nodes = ['a', 'b'], entries = { 'src/one.txt': file('1'), 'src/two.txt': file('2') }, digest = manifestDigest(entries, policy), at = new Date().toISOString();
  db.put('projects', { id: 'p' }); db.put('sourceSyncConfigs', { id: 'p', projectId: 'p', enabled: true, generation: 1, nodeIds: nodes, scopeKind: 'directory', displayNodeId: 'a' });
  db.put('sourceSyncManifests', { id: 'p:r', projectId: 'p', repositoryId: 'r', generation: 1, revision: 1, baseCommit: null, scopePolicy: policy, entries, origins: {}, digest });
  for (const nodeId of nodes) db.put('sourceSyncDevices', { id: `p:r:${nodeId}`, projectId: 'p', repositoryId: 'r', nodeId, generation: 1, revision: 1, entries });
  const sync = new SourceSync({ db, online: () => true, change() {}, now: Date.now });
  const run = (batchId, held) => {
    const bindings = nodes.map(nodeId => ({ repositoryId: 'r', nodeId, root: '/x', localRoot: '/x', scopePolicy: policy }));
    db.put('sourceSyncBatches', { id: batchId, projectId: 'p', kind: 'sync', status: 'capturing', repositoryIds: ['r'], nodeIds: nodes, conflictIds: [], bindings, generation: 1, revision: 1, scopeKind: 'directory', boundedTransfers: true, sourceNodeId: 'a', actor: { kind: 'watcher' }, createdAt: at });
    const commands = nodes.map(nodeId => db.put('sourceSyncCommands', { id: `${batchId}-${nodeId}`, projectId: 'p', batchId, repositoryId: 'r', nodeId, action: 'capture', boundedTransfers: true, generation: 1, scopeKind: 'directory', scopePolicy: policy, root: '/x', baseCommit: null, status: 'pending' }));
    const list = held => ({ repositoryId: 'r', generation: 1, scopeKind: 'directory', scopePolicy: policy, capturePolicy: DIRECTORY_SYNC_CAPTURE_POLICY, baseCommit: null, entries: held, digest: manifestDigest(held, policy), excluded: [] });
    const put = db.put.bind(db), written = []; db.put = (kind, value) => { if (['sourceSyncManifests', 'sourceSyncVersions', 'sourceSyncDevices'].includes(kind)) written.push(`${kind}/${value.id}`); return put(kind, value); };
    try { for (const command of commands) sync.acceptReceipt(command.nodeId, { commandId: command.id, result: { status: 'completed', base: list({}), manifest: list(held[command.nodeId]) } }); } finally { delete db.put; }
    return written;
  };
  const first = run('b1', { a: entries, b: entries }); assert.equal(first.length, 1); assert.match(first[0], /^sourceSyncVersions\//, 'only the version nothing had recorded yet');
  assert.deepEqual(run('b2', { a: entries, b: entries }), []); assert.equal(db.get('sourceSyncBatches', 'b2').status, 'completed'); assert.equal(db.get('sourceSyncBatches', 'b2').sourceInputs[0].manifestRevision, 1);
  const next = { ...entries, 'src/one.txt': file('one') }, written = run('b3', { a: next, b: entries });
  assert.deepEqual(written.filter(x => !x.startsWith('sourceSyncVersions')), ['sourceSyncManifests/p:r', 'sourceSyncDevices/p:r:a']); assert.equal(written.length, 3);
  const manifest = db.get('sourceSyncManifests', 'p:r'); assert.deepEqual([manifest.revision, manifest.digest, manifest.origins['src/one.txt'].nodeId], [2, manifestDigest(next, policy), 'a']);
  assert.deepEqual(db.get('sourceSyncDevices', 'p:r:a').entries, next); assert.deepEqual(db.get('sourceSyncDevices', 'p:r:b').entries, entries, 'the other device follows with its own receipt');
  assert.deepEqual(db.listSourceSyncCommands({ projectId: 'p', batchId: 'b3', action: 'apply' }).map(c => [c.nodeId, c.changes.map(x => x.path)]), [['b', ['src/one.txt']]]);
});

test('the session list of a device comes for every CLI in one answer', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-home-slow-')), db = new Store(join(dir, 'home.sqlite')), key = 'worker-key', createdAt = '2026-01-01T00:00:00.000Z'; let server, ws;
  const until = async (done, what) => { for (const end = Date.now() + 15000; !await done(); await new Promise(r => setTimeout(r, 25))) if (Date.now() > end) throw Error(`timed out: ${what}`); };
  t.after(async () => { ws?.close(); if (server && server.exitCode === null) { server.kill('SIGTERM'); await until(() => server.exitCode !== null || server.signalCode !== null, 'exit'); } rmSync(dir, { recursive: true, force: true }); });
  for (const [id, runtime] of [['one', 'claude'], ['two', 'codex'], ['three', 'grok']]) db.put('nativeCatalogEntries', { id, nodeId: 'n1', runtime, sessionId: `s-${id}`, title: id, status: 'ready', createdAt }); db.close();
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const { address, port } = socket.address(); await new Promise(r => socket.close(r));
  server = spawn(process.execPath, ['src/home.mjs'], { cwd: root, env: { PATH: process.env.PATH, HOST: address, PORT: String(port), DATA_DIR: dir, WORKER_TOKEN: key, LANG: 'en' }, stdio: 'ignore' });
  const url = `http://${address}:${port}`; await until(() => fetch(`${url}/healthz`).then(r => r.ok, () => false), 'Home');
  const asked = [], held = []; ws = new WebSocket(`${url.replace('http', 'ws')}/worker`, { headers: { Authorization: `Bearer ${key}` } });
  const reply = m => ws.send(JSON.stringify({ type: 'reply', id: m.id, ...(m.path.runtime === 'grok' ? { error: 'cannot read' } : { result: { partial: m.path.runtime === 'codex', items: m.path.runtime === 'claude' ? [{ id: 'one', entryId: 'one', nodeId: 'n1', runtime: 'claude', origin: 'dialog', sessionId: 's-one', title: 'renamed', status: 'ready', modifiedAt: '2026-01-02T00:00:00.000Z' }] : [] } }) }));
  ws.on('message', raw => { const m = JSON.parse(raw); if (m.type !== 'query') return; if (m.action !== 'native_sessions') return ws.send(JSON.stringify({ type: 'reply', id: m.id, result: {} })); asked.push(m.path.runtime); held.push(m); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'register', nativeTurns: [], node: { id: 'n1', name: 'xxxxx', platform: 'linux', runtimes: [], capabilities: { nativeSessions: 2, nativeSessionOwnership: 1 } } }));
  await until(async () => (await (await fetch(`${url}/api/state`)).json()).workers.find(w => w.id === 'n1')?.online, 'the device');
  const list = async more => (await fetch(`${url}/api/native-sessions/n1?${new URLSearchParams({ scope: 'created', ...more })}`)).json();
  const saved = await list({ runtime: 'all', cached: '1' }); assert.deepEqual(asked, [], 'the saved copy asks no device'); assert.ok(Object.values(saved.runtimes).every(x => x.cached)); assert.deepEqual(ids(Object.values(saved.runtimes).flatMap(x => x.items)).sort(), ['one', 'three', 'two']);
  const answer = list({ runtime: 'all' }); await until(() => held.length === 4, 'all four questions before any answer'); assert.deepEqual(asked.toSorted(), ['agy', 'claude', 'codex', 'grok']); held.forEach(reply);
  const { runtimes } = await answer;
  assert.deepEqual(runtimes.claude.items.map(x => [x.id, x.title]), [['one', 'renamed']]); assert.equal(runtimes.codex.partial, true); assert.deepEqual(ids(runtimes.codex.items), ['two']); assert.deepEqual(runtimes.agy.items, []);
  assert.match(runtimes.grok.error, /cannot read/); assert.equal(runtimes.grok.items, undefined, 'one CLI that fails hides no other');
  held.length = 0; const single = list({ runtime: 'claude' }); await until(() => held.length === 1, 'one question'); reply(held[0]); assert.deepEqual((await single).items, runtimes.claude.items, 'a page of the version before asks per CLI');
  assert.match((await list({ runtime: 'all', scope: 'group', cached: '1' })).error, /Unsupported CLI/);
  ws.close(); await until(async () => !(await (await fetch(`${url}/api/state`)).json()).workers.find(w => w.id === 'n1').online, 'the disconnect');
  const offline = await list({ runtime: 'all' }); assert.deepEqual(Object.values(offline.runtimes).map(x => [x.offline, x.partial]), Array(4).fill([true, false])); assert.equal(offline.runtimes.claude.items[0].title, 'renamed', 'what the device last said is kept');
});
