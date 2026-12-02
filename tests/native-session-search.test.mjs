// Sessions page search: each device indexes the messages of its registered native sessions (never tool calls or output),
// reads only new bytes after the first pass, starts over for a replaced file, drops sessions no longer registered, and gives
// each hit the id the history page uses for that message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeSessionIndex, snippetAt, registeredSources, inScope } from '../src/native-session-index.mjs';
import { symlink, readdir } from 'node:fs/promises';
import { TextIndex } from '../src/text-index.mjs';

const line = value => `${JSON.stringify(value)}\n`;
const claudeUser = (text, timestamp) => line({ type: 'user', timestamp, message: { role: 'user', content: text } });
const claudeReply = (text, timestamp) => line({ type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'secret-command --flag' } }] } });
const claudeToolResult = timestamp => line({ type: 'user', timestamp, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'TOOL OUTPUT 分页读取' }] } });
const codexMessage = (role, text, timestamp) => line({ type: 'response_item', timestamp, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });

async function drain(index) { while (await index.step()); }

test('messages are indexed, tool calls and output are not; Traditional finds Simplified; hits carry the page ids', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ns-'));
  try {
    const claude = join(dir, 'c.jsonl'), codex = join(dir, 'x.jsonl');
    await writeFile(claude, claudeUser('为什么会话页只显示一条', '2026-12-01T01:00:00Z') + claudeReply('历史超过 12 MB 时分页读取返回空页', '2026-12-01T01:01:00Z') + claudeToolResult('2026-12-01T01:02:00Z'));
    await writeFile(codex, codexMessage('user', 'Deploy the relay', '2026-12-01T03:00:00Z') + codexMessage('assistant', 'The relay is up', '2026-12-01T03:01:00Z'));
    const index = new NativeSessionIndex({ schedule: () => null });
    index.track([{ runtime: 'claude', sessionId: 'c1', path: claude }, { runtime: 'codex', sessionId: 'x1', path: codex }]);
    await drain(index);
    const keys = ['claude:c1', 'codex:x1'];
    const [hit] = index.search({ query: '分頁讀取', keys }).sessions;
    assert.equal(hit.key, 'claude:c1');
    assert.deepEqual(hit.hits.map(h => [h.role, h.offset, h.index]), [['assistant', Buffer.byteLength(claudeUser('为什么会话页只显示一条', '2026-12-01T01:00:00Z')), 0]]);
    assert.equal(await snippetAt(claude, 'claude', hit.hits[0].offset, hit.hits[0].index, '分页读取'), '历史超过 12 MB 时分页读取返回空页');
    assert.deepEqual(index.search({ query: 'TOOL OUTPUT', keys }).sessions, []);
    assert.deepEqual(index.search({ query: 'secret-command', keys }).sessions, []);
    assert.deepEqual(index.search({ query: 'relay', keys }).sessions.map(s => [s.key, s.count]), [['codex:x1', 2]]);
    assert.deepEqual(index.search({ query: 'relay', keys: ['claude:c1'] }).sessions, [], 'only the sessions in scope');
    assert.equal(await index.progress(keys), 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('only new bytes are read; a replaced file starts over; an unfinished line waits; a session no longer registered leaves', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ns-'));
  try {
    const path = join(dir, 's.jsonl');
    await writeFile(path, claudeUser('first question', '2026-12-01T01:00:00Z'));
    const index = new NativeSessionIndex({ schedule: () => null });
    index.track([{ runtime: 'claude', sessionId: 's1', path }]);
    await drain(index);
    // A line still being written is not indexed until it is complete.
    await appendFile(path, '{"type":"user","timestamp":"2026-12-01T02:00:00Z","message":{"role":"user","content":"cursor qu');
    await drain(index);
    assert.deepEqual(index.search({ query: 'cursor', keys: ['claude:s1'] }).sessions, []);
    await appendFile(path, 'estion"}}\n');
    await drain(index);
    assert.equal(index.search({ query: 'cursor question', keys: ['claude:s1'] }).sessions[0].count, 1);
    // A small growing file is read on from where it was, not started over on each append.
    const before = index.index.db.prepare("SELECT COUNT(*) AS n FROM docs").get().n;
    await appendFile(path, claudeUser('third question', '2026-12-01T03:00:00Z'));
    await drain(index);
    assert.equal(index.index.db.prepare("SELECT COUNT(*) AS n FROM docs").get().n, before + 1);
    // A same-size rewrite of the start is a replaced file.
    await writeFile(path, claudeUser('brand new content', '2026-12-02T00:00:00Z'));
    await drain(index);
    assert.deepEqual(index.search({ query: 'first question', keys: ['claude:s1'] }).sessions, []);
    assert.equal(index.search({ query: 'brand new', keys: ['claude:s1'] }).sessions.length, 1);
    // A search names every registered session: one no longer among them leaves the index.
    index.track([]);
    assert.deepEqual(index.search({ query: 'brand new', keys: ['claude:s1'] }).sessions, []);
    assert.equal(index.index.db.prepare('SELECT COUNT(*) AS n FROM docs').get().n, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the sources are the registered sessions with their history files, as the Sessions page lists them', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wb-ns-home-'));
  try {
    const workspace = '/xxxxx/project', id = '11111111-2222-3333-4444-555555555555';
    const folder = join(home, '.claude', 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${id}.jsonl`), claudeUser('hello from a registered session', '2026-12-01T01:00:00Z'));
    await writeFile(join(folder, '99999999-2222-3333-4444-555555555555.jsonl'), claudeUser('an unregistered session', '2026-12-01T01:00:00Z'));
    const registry = [{ id: 'entry-1', entryId: 'entry-1', runtime: 'claude', sessionId: id, workspace, title: 'Saved', status: 'ready', createdAt: '2026-12-01T00:00:00Z' }];
    const sources = await registeredSources('claude', { env: { HOME: home }, registry });
    assert.deepEqual(sources.map(source => [source.sessionId, source.path.endsWith(`${id}.jsonl`), source.item.origin]), [[id, true, 'dialog']]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the text index searches several scopes at once', () => {
  const index = new TextIndex();
  index.put('a', { scope: 's1', kind: 'user', text: 'alpha beta' });
  index.put('b', { scope: 's2', kind: 'user', text: 'alpha gamma' });
  index.put('c', { scope: 's3', kind: 'user', text: 'alpha delta' });
  assert.deepEqual(index.search({ query: 'alpha', scopes: ['s1', 's3'] }).hits.map(hit => hit.ref).sort(), ['a', 'c']);
  assert.deepEqual(index.search({ query: 'alpha', scopes: [] }).hits, []);
});

test('context the page hides is not indexed; many hits still list every session; a cut last line counts as read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ns-'));
  try {
    const a = join(dir, 'a.jsonl'), b = join(dir, 'b.jsonl');
    await writeFile(a, claudeUser('<system-reminder>hidden-instruction-word</system-reminder>visible question', '2026-12-01T01:00:00Z')
      + Array.from({ length: 2500 }, (_, i) => claudeReply(`common-term reply ${i}`, '2026-12-02T01:00:00Z')).join('')
      + '{"type":"user","message":{"role":"user","content":"cut off');
    await writeFile(b, Array.from({ length: 10 }, (_, i) => claudeReply(`common-term older ${i}`, '2026-11-01T01:00:00Z')).join(''));
    const index = new NativeSessionIndex({ schedule: () => null });
    index.track([{ runtime: 'claude', sessionId: 'a', path: a }, { runtime: 'claude', sessionId: 'b', path: b }]);
    await drain(index);
    const keys = ['claude:a', 'claude:b'];
    assert.deepEqual(index.search({ query: 'hidden-instruction-word', keys }).sessions, []);
    assert.equal(index.search({ query: 'visible question', keys }).sessions.length, 1);
    const found = index.search({ query: 'common-term', keys });
    assert.deepEqual(found.sessions.map(s => [s.key, s.count]), [['claude:a', 2500], ['claude:b', 10]]);
    assert.equal(found.sessions[0].hits.length, 200);
    assert.equal(await index.progress(keys), 1, 'an unfinished last line does not keep it at 99%');
    assert.equal(inScope({ origin: 'dialog' }, 'created'), true);
    assert.equal(inScope({ origin: 'managed' }, 'created'), false);
    assert.equal(inScope({ origin: 'managed' }, 'group'), true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a damaged index file is set aside and rebuilt; a history file swapped for a symlink is not read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ns-'));
  try {
    const path = join(dir, 'native-search.sqlite');
    await writeFile(path, 'not a database');
    const index = new NativeSessionIndex({ path, schedule: () => null, log: { error() {} } });
    assert.ok((await readdir(dir)).some(name => name.startsWith('native-search.sqlite.damaged-')));
    const history = join(dir, 'h.jsonl'), outside = join(dir, 'outside.jsonl'), root = join(dir, 'root');
    await writeFile(outside, claudeUser('outside secret words', '2026-12-01T01:00:00Z'));
    await (await import('node:fs/promises')).mkdir(root);
    await symlink(outside, join(root, 'link.jsonl'));
    index.track([{ runtime: 'claude', sessionId: 'l', path: join(root, 'link.jsonl'), root }]);
    await drain(index);
    assert.deepEqual(index.search({ query: 'outside secret', keys: ['claude:l'] }).sessions, []);
    index.close();
    void history;
  } finally { await rm(dir, { recursive: true, force: true }); }
});
