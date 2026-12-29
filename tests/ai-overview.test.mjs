// The AI overview on Home: one row per chat or session, working first, from the newest records and what devices report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AiOverview } from '../src/ai-overview.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { Store } from '../src/store.mjs';

const day = new Date(2026, 11, 29, 16, 0, 0), NOW = day.getTime(), at = min => new Date(NOW - min * 60_000).toISOString();
function setup(outside = {}) {
  const db = new Store(':memory:'), asked = [], online = id => id !== 'off';
  new NativeTurnsHome({ db, online, send() {}, change() {} });
  db.put('projects', { id: 'p1', name: 'TMS', defaultChatTitle: 'TMS AI' }); db.put('projects', { id: 'sys', name: 'System', systemConfig: true });
  db.put('projects', { id: 'assistant', name: 'Assistant', systemConfig: true, assistant: true });
  db.put('groupConversations', { id: 'chat-2', projectId: 'p1', title: 'Video review' });
  db.put('nativeCatalogEntries', { id: 'e1', nodeId: 'mac', runtime: 'claude', sessionId: 's1', title: 'Fix login' });
  for (const id of ['mac', 'off']) db.put('workers', { id, name: id, capabilities: { outsideSessions: 1 } });
  db.put('workers', { id: 'old', name: 'old', capabilities: {} });
  const query = async ({ nodeId }, action, input) => { asked.push([nodeId, action, input]); return { items: await outside.items || [] }; };
  const overview = new AiOverview({ db, online, query, clock: () => overview.time || NOW });
  const run = (id, status, more = {}) => db.put('runs', { id, projectId: 'p1', nodeId: 'mac', roleId: 'r', roleSnapshot: { runtime: 'codex' }, status, createdAt: at(30), startedAt: at(29), ...(status === 'succeeded' ? { finishedAt: at(10) } : {}), ...more });
  const turn = (id, status, more = {}) => db.put('nativeTurns', { id, nodeId: 'mac', runtime: 'claude', sessionId: 's1', status, createdAt: at(20), ...(status === 'succeeded' ? { endedAt: at(5) } : {}), ...more });
  return { db, overview, asked, run, turn, rows: async () => (await overview.read()).items.map(i => [i.title, i.app, i.via.join(), i.state]) };
}

test('one row per chat and session: working first by start, then ended by end', async () => {
  const s = setup();
  s.run('a', 'succeeded'); s.run('b', 'running', { startedAt: at(12) }); s.run('b2', 'running', { startedAt: at(3), roleSnapshot: { runtime: 'claude' } });
  s.run('c', 'succeeded', { conversationId: 'chat-2', finishedAt: at(60) }); s.run('d', 'succeeded', { projectId: 'assistant', finishedAt: at(2) }); s.run('e', 'running', { projectId: 'sys' });
  s.turn('t1', 'succeeded'); s.turn('t2', 'running', { createdAt: at(1) });
  const seen = await s.overview.read();
  assert.deepEqual(seen.items.map(i => [i.title, i.via, i.state, i.startedAt]), [['Fix login', ['claude'], 'running', at(1)], ['TMS AI', ['codex', 'claude'], 'running', at(12)], ['Assistant', ['codex'], 'done', null], ['Video review', ['codex'], 'done', null]]);
  assert.deepEqual([seen.running, seen.doneToday], [2, 2]);
});

test('waiting for an answer is its own state, and work on an offline device is not shown as working', async () => {
  const s = setup(); s.run('a', 'waiting_user'); s.turn('t', 'running', { nodeId: 'off' }); assert.deepEqual(await s.rows(), [['TMS AI', 'workbench', 'codex', 'waiting']]);
  s.run('b', 'running'); assert.equal((await s.rows())[0][3], 'running');
});

test('only eight are listed, while the count covers the day', async () => {
  const s = setup();
  for (let i = 0; i < 12; i++) { s.db.put('groupConversations', { id: `g${i}`, projectId: 'p1', title: `Chat ${i}` }); s.run(`r${i}`, 'succeeded', { conversationId: `g${i}`, finishedAt: at(100 - i) }); }
  s.run('yesterday', 'succeeded', { conversationId: 'chat-2', createdAt: at(1500), finishedAt: at(1400) });
  const seen = await s.overview.read(); assert.equal(seen.items.length, 8); assert.equal(seen.items[0].title, 'Chat 11'); assert.equal(seen.doneToday, 12);
});

test('devices add what runs outside, once, and a session known here keeps its name', async () => {
  const s = setup({ items: [{ id: 'cx', app: 'codex-desktop', title: 'Life memory', startedAt: at(4), endedAt: null }, { id: 's1', app: 'codex-cli', title: 'raw', startedAt: at(2), endedAt: null }, { id: 'w', app: 'workbuddy', title: 'Articles', startedAt: null, endedAt: at(70) }, { id: 'loose', app: 'codex-desktop', title: 'Taken over', startedAt: null, endedAt: at(8) }] });
  s.turn('t1', 'succeeded'); s.turn('t2', 'succeeded', { runtime: 'codex', sessionId: 'loose', endedAt: at(9) });
  assert.deepEqual(await s.rows(), [['Fix login', 'workbench', 'claude', 'running'], ['Life memory', 'codex-desktop', '', 'running'], ['Taken over', 'workbench', 'codex', 'done'], ['Articles', 'workbuddy', '', 'done']]);
  assert.deepEqual(s.asked.map(a => a.slice(0, 2)), [['mac', 'outside_sessions']], 'neither offline devices nor older Workers are asked');
  await s.overview.read(); assert.equal(s.asked.length, 1, 'an answer serves ten seconds');
  s.overview.time = NOW + 11_000; await s.overview.read(); assert.equal(s.asked.length, 2);
});

test('a slow device does not hold the page up, and a failed answer keeps the last one', async () => {
  let done; const s = setup({ items: new Promise(resolve => { done = resolve; }) }), from = Date.now();
  assert.deepEqual(await s.rows(), []); assert.ok(Date.now() - from < 3000);
  done([{ id: 'cx', app: 'codex-desktop', title: 'Late', startedAt: at(1), endedAt: null }]); await new Promise(r => setTimeout(r, 5));
  assert.equal((await s.rows())[0][0], 'Late');
  s.overview.query = async () => { throw new Error('offline'); }; s.overview.time = NOW + 60_000;
  assert.equal((await s.rows())[0][0], 'Late');
});

test('an ended record is read once, and records are taken newest first through the kind index', async () => {
  const s = setup(); for (let i = 0; i < 30; i++) s.run(`r${i}`, 'succeeded'); await s.overview.read();
  const read = []; const prepare = s.db.db.prepare.bind(s.db.db); s.db.db.prepare = sql => { if (sql.includes('kind=? AND id=?') && sql.includes('json_extract')) read.push(sql); return prepare(sql); };
  await s.overview.read(); assert.equal(read.length, 0);
  const plan = prepare('EXPLAIN QUERY PLAN SELECT rowid AS seq,id FROM records WHERE kind=? AND rowid<? ORDER BY rowid DESC LIMIT ?').all('runs', 1e9, 40).map(r => r.detail).join(' ');
  assert.match(plan, /records_kind /); assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('a device that cannot answer takes nothing else down, and one that sleeps keeps what ended there', async () => {
  const s = setup({ items: [{ id: 'x', app: 'codex-desktop', title: 'Done outside', startedAt: null, endedAt: at(7) }, { id: 'y', app: 'codex-desktop', title: 'Works outside', startedAt: at(3), endedAt: null }] });
  s.run('a', 'succeeded'); const names = async () => (await s.overview.read()).items.map(i => i.title);
  assert.deepEqual(await names(), ['Works outside', 'Done outside', 'TMS AI']);
  s.overview.query = () => { throw new Error('fs stalled'); }; s.overview.time = NOW + 60_000; assert.deepEqual(await names(), ['Works outside', 'Done outside', 'TMS AI']);
  s.overview.online = () => false; assert.deepEqual(await names(), ['Done outside', 'TMS AI']);
});

test('a session whose turn ended here works again only with a newer turn; a deleted one is not shown', async () => {
  const outside = { items: [{ id: 's1', app: 'codex-cli', title: 'raw', startedAt: at(19), endedAt: null }] }, s = setup(outside);
  s.turn('t1', 'interrupted', { endedAt: at(5) }); s.turn('gone', 'succeeded', { sessionId: 'deleted', endedAt: at(8) });
  s.db.put('nativeCatalogEntries', { id: 'e2', nodeId: 'mac', runtime: 'claude', sessionId: '12345678-9', title: '<command>x</command>' }); s.turn('t3', 'succeeded', { sessionId: '12345678-9', endedAt: at(9) });
  const seen = await s.overview.read(); assert.deepEqual(seen.items.map(i => [i.title, i.state]), [['Fix login', 'done'], ['12345678', 'done']]); assert.equal(seen.doneToday, 2);
  outside.items = [{ ...outside.items[0], startedAt: at(2) }]; s.overview.time = NOW + 11_000; assert.equal((await s.rows())[0][3], 'running');
});

test('a Home with few chats does not read all its runs to fill the list', async () => {
  const s = setup(); for (let i = 0; i < 500; i++) s.run(`r${i}`, 'succeeded', { createdAt: at(3000 - i), finishedAt: at(2990 - i) });
  let read = 0; const prepare = s.db.db.prepare.bind(s.db.db); s.db.db.prepare = sql => { if (sql.includes('kind=? AND id=?') && sql.includes('json_extract')) read++; return prepare(sql); };
  assert.deepEqual(await s.rows(), [['TMS AI', 'workbench', 'codex', 'done']]); assert.equal(read, 240);
});
