// The token page ranks roles and chats by what their turns used, from each run's reported usage: Claude reports a turn,
// Codex a running thread total (a turn is the rise since the thread's previous turn).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTokenUsage, usageByRoleAndChat, TokenUsage } from '../src/token-usage.mjs';
import { usageRanks } from '../public/token-usage.js';
import { CliPrintSession } from '../src/cli-print-session.mjs';
import { Store } from '../src/store.mjs';

const claude = (id, usage, extra = {}) => ({ id, roleId: 'opus', projectId: 'p1', nodeId: 'mac', roleSnapshot: { runtime: 'claude', name: 'Opus' }, createdAt: '2026-12-10T01:00:00Z', finishedAt: '2026-12-10T01:05:00Z', usage, ...extra });
const codex = (id, at, usage, extra = {}) => ({ id, roleId: 'gpt', projectId: 'p1', nodeId: 'mac', roleSnapshot: { runtime: 'codex', name: 'GPT' }, nativeSessionId: 'thread-1', createdAt: at, finishedAt: at, usage, ...extra });
const cx = (input, cached, output) => ({ inputTokens: input, cachedInputTokens: cached, outputTokens: output, totalTokens: input + output, source: 'runtime' });

test('a Claude turn counts as reported; a Codex turn is the rise of its thread total', () => {
  const usage = runTokenUsage([
    claude('c1', { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }),
    codex('x2', '2026-12-10T02:00:00Z', cx(1500, 1000, 90)),
    codex('x1', '2026-12-10T01:00:00Z', cx(1000, 600, 40)),
    // The count started over (a new app-server that did not restore it): the whole sample is this turn.
    codex('x3', '2026-12-10T03:00:00Z', cx(300, 100, 10)),
    claude('none', null), claude('odd', { something: 1 })
  ]);
  assert.deepEqual(usage.get('c1'), { inputTokens: 4, outputTokens: 50, cacheCreationTokens: 100, cacheReadTokens: 1000, totalTokens: 1154 });
  assert.deepEqual(usage.get('x1'), { inputTokens: 400, outputTokens: 40, cacheCreationTokens: 0, cacheReadTokens: 600, totalTokens: 1040 }, 'Codex input includes its cached part');
  assert.deepEqual(usage.get('x2'), { inputTokens: 100, outputTokens: 50, cacheCreationTokens: 0, cacheReadTokens: 400, totalTokens: 550 });
  assert.deepEqual(usage.get('x3'), { inputTokens: 200, outputTokens: 10, cacheCreationTokens: 0, cacheReadTokens: 100, totalTokens: 310 });
  assert.equal(usage.has('none'), false); assert.equal(usage.has('odd'), false);
});

test('roles and chats are ranked within the dates and devices asked for', () => {
  const db = new Store(':memory:');
  db.put('projects', { id: 'p1', name: 'TMS', defaultChatTitle: 'Main' });
  db.put('groupConversations', { id: 'chat-2', projectId: 'p1', title: 'Video review' });
  db.put('roles', { id: 'opus', projectId: 'p1', name: 'Opus' });
  db.put('roles', { id: 'gpt', projectId: 'p1', name: 'GPT' });
  const u = n => ({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: n, output_tokens: 0 });
  for (const run of [
    claude('a', u(100)), claude('b', u(300), { conversationId: 'chat-2' }),
    codex('g1', '2026-12-10T01:00:00Z', cx(50, 0, 0)), codex('g0', '2026-12-08T01:00:00Z', cx(20, 0, 0)),
    claude('early', u(999), { finishedAt: '2026-12-08T01:00:00Z' }),
    claude('elsewhere', u(999), { nodeId: 'other' }),
    claude('silent', null),
    // Shanghai is eight hours ahead: this run ended on the 11th there.
    claude('late', u(7), { finishedAt: '2026-12-10T17:00:00Z' })
  ]) db.put('runs', run);
  const report = usageByRoleAndChat(db, { from: '2026-12-10', to: '2026-12-10', nodeIds: ['mac'], timezone: 'Asia/Shanghai' });
  assert.deepEqual(report.byRole.map(r => [r.name, r.totalTokens, r.runs, r.runtime]), [['Opus', 400, 2, 'claude'], ['GPT', 30, 1, 'codex']], 'the Codex turn before the range still sets its baseline');
  assert.deepEqual(report.byChat.map(c => [c.title, c.totalTokens]), [['Video review', 300], ['Main', 130]]);
  assert.equal(report.runsMeasured, 3); assert.equal(report.runsUnmeasured, 1);
  assert.equal(usageByRoleAndChat(db, { from: '2026-12-11', to: '2026-12-11', nodeIds: ['mac'], timezone: 'Asia/Shanghai' }).byRole[0].totalTokens, 7);
  const tokenUsage = new TokenUsage(db, null, () => true, () => {}, () => new Date('2026-12-12T00:00:00Z'), 'Asia/Shanghai');
  db.put('workers', { id: 'mac', name: 'Mac' });
  assert.equal(tokenUsage.report({ from: '2026-12-10', to: '2026-12-10', nodeIds: ['mac'] }).byRole.length, 2, 'the existing report carries the ranking');
});

test('the ranking keeps the largest rows and folds two or more of the rest', () => {
  const rows = n => Array.from({ length: n }, (_, i) => ({ name: `r${i}`, runs: 1, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 10 - i, totalTokens: 10 - i }));
  assert.equal(usageRanks(rows(9), 8).rest, null, 'a single leftover keeps its own row');
  const folded = usageRanks([...rows(10), { name: 'zero', totalTokens: 0 }], 8);
  assert.equal(folded.rows.length, 8); assert.deepEqual([folded.rest.count, folded.rest.totalTokens], [2, 3]); assert.equal(folded.total, 55);
});

test('one Claude run adds up its results, and a subagent after the result does not replace them', () => {
  const out = [], session = new CliPrintSession({ cwd: '/xxxxx', runtime: 'claude', model: 'm', keepAlive: true, emit: (type, payload) => out.push({ type, ...payload }) });
  const result = usage => ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's', usage });
  const last = () => out.filter(e => e.type === 'usage').at(-1);
  // A background subagent keeps the run open after the first result; its summary turn ends it (as in background-tasks.test.mjs).
  const tasks = list => ({ type: 'system', subtype: 'background_tasks_changed', tasks: list, session_id: 's' });
  session.receive({ type: 'system', subtype: 'init', session_id: 's' });
  session.receive(tasks([{ task_id: 't1', task_type: 'local_agent', description: 'review' }]));
  session.receive(result({ input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 }));
  assert.equal(session.done, false);
  session.receive({ type: 'stream_event', session_id: 's', parent_tool_use_id: 'toolu_1', event: { type: 'message_delta', usage: { input_tokens: 1, output_tokens: 1 } } });
  assert.equal(last().cache_read_input_tokens, 100, 'a subagent stream is not the turn');
  session.receive({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed', session_id: 's' });
  session.receive(tasks([]));
  session.receive(result({ input_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, output_tokens: 7 }));
  assert.equal(session.done, true);
  assert.deepEqual([last().input_tokens, last().cache_creation_input_tokens, last().cache_read_input_tokens, last().output_tokens], [5, 10, 150, 12]);
});

test('a Claude run stopped before its last result keeps the sum so far; a subagent progress report is not usage', () => {
  const out = [], session = new CliPrintSession({ cwd: '/xxxxx', runtime: 'claude', model: 'm', keepAlive: true, emit: (type, payload) => out.push({ type, ...payload }) });
  const usage = () => out.filter(e => e.type === 'usage').at(-1);
  session.receive({ type: 'system', subtype: 'init', session_id: 's' });
  session.receive({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't1', task_type: 'local_agent' }], session_id: 's' });
  session.receive({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's', usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 } });
  session.receive({ type: 'system', subtype: 'task_progress', task_id: 't1', usage: { total_tokens: 42000, tool_uses: 3, duration_ms: 900 }, session_id: 's' });
  assert.equal(usage().cache_read_input_tokens, 100, 'progress carries no token counts');
  session.receive({ type: 'stream_event', session_id: 's', event: { type: 'message_delta', usage: { input_tokens: 1, cache_read_input_tokens: 30, output_tokens: 4 } } });
  assert.deepEqual([usage().input_tokens, usage().cache_read_input_tokens, usage().output_tokens], [3, 130, 9], 'the sum so far plus the call in progress');
});
