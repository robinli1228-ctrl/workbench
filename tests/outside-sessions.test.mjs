// The AI overview's device side: which sessions run outside Workbench, whether they work, and how little is read for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outsideSessions } from '../src/outside-sessions.mjs';

const NOW = Date.parse('2026-12-29T08:00:00Z'), iso = min => new Date(NOW - min * 60_000).toISOString();
const id = n => `01a2bf81-5ec2-76b1-8411-${String(n).padStart(12, '0')}`;
const event = (min, type, extra = {}) => `${JSON.stringify({ timestamp: iso(min), type: 'event_msg', payload: { type, ...extra } })}\n`;
const meta = (n, extra) => `${JSON.stringify({ timestamp: iso(500), type: 'session_meta', payload: { id: id(n), cwd: '/work/shop', originator: 'Codex Desktop', source: 'vscode', thread_source: 'user', ...extra } })}\n`;
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'outside-')), env = { CODEX_HOME: join(root, 'codex'), WORKBUDDY_HOME: join(root, 'wb') };
  const day = join(env.CODEX_HOME, 'sessions/2026/12/29'), buddy = join(env.WORKBUDDY_HOME, 'projects/p1');
  await mkdir(day, { recursive: true }); await mkdir(buddy, { recursive: true });
  const age = (path, min) => utimes(path, new Date(NOW - min * 60_000), new Date(NOW - min * 60_000));
  const codex = async (n, text, min, extra) => { const path = join(day, `rollout-2026-12-29T10-00-00-${id(n)}.jsonl`); await writeFile(path, meta(n, extra) + text); await age(path, min); return path; };
  return { env, buddy, age, codex, list: extra => outsideSessions({ env, now: NOW, ...extra }).then(r => r.items) };
}

test('a Codex session works from task_started to its end, and is named by the app', async () => {
  const s = await setup();
  await s.codex(1, event(50, 'task_started') + event(40, 'task_complete') + event(9, 'task_started') + event(1, 'agent_message', { message: 'a quoted "type":"task_complete" is text' }), 1);
  await s.codex(2, event(30, 'task_started') + event(20, 'turn_aborted'), 20);
  await writeFile(join(s.env.CODEX_HOME, 'session_index.jsonl'), `${JSON.stringify({ id: id(1), thread_name: 'Old name' })}\n${JSON.stringify({ id: id(1), thread_name: 'Life memory' })}\n`);
  assert.deepEqual(await s.list(), [
    { id: id(1), app: 'codex-desktop', title: 'Life memory', startedAt: iso(9), endedAt: null },
    { id: id(2), app: 'codex-desktop', title: 'shop', startedAt: null, endedAt: iso(20) },
  ]);
});

test('Workbench runs, helper threads and files without a turn are left out; a CLI session is told from the app', async () => {
  const s = await setup(), turn = event(5, 'task_started');
  await s.codex(1, turn, 1, { originator: 'agent_collaboration_worker' });
  await s.codex(2, turn, 2, { source: { subagent: { thread_spawn: { parent_thread_id: id(9) } } }, thread_source: 'subagent' });
  await s.codex(3, '', 3);
  await s.codex(4, turn, 4, { originator: 'codex_cli_rs' });
  await s.codex(5, turn, 5, { originator: 'codex_exec' }); await s.codex(6, turn, 6, { originator: 'agent_workbench_probe' });
  assert.deepEqual((await s.list()).map(i => [i.id, i.app]), [[id(4), 'codex-cli']]);
});

test('a turn whose file went silent for half an hour has ended with the last write', async () => {
  const s = await setup(); await s.codex(1, event(90, 'task_started'), 31);
  assert.deepEqual((await s.list()).map(i => [i.startedAt, i.endedAt]), [[null, iso(31)]]);
});

test('WorkBuddy ends with its terminal state and is named by the latest question', async () => {
  const s = await setup(), path = join(s.buddy, 'chat-1.jsonl'), line = value => `${JSON.stringify(value)}\n`;
  const ask = (min, text) => line({ id: 'a', timestamp: NOW - min * 60_000, type: 'message', role: 'user', content: [{ type: 'input_text', text: `<system-reminder>rules</system-reminder>\n<user_query>${text}</user_query>` }] });
  const over = min => line({ id: 'b', timestamp: NOW - min * 60_000, type: 'acp-terminal-state', stopReason: 'end_turn' });
  await writeFile(path, ask(60, 'First "thing"') + over(55) + ask(8, 'Pick today\'s\narticles') + over(6)); await s.age(path, 6);
  assert.deepEqual(await s.list(), [{ id: 'chat-1', app: 'workbuddy', title: "Pick today's articles", startedAt: null, endedAt: iso(6) }]);
  await appendFile(path, ask(2, 'One more')); await s.age(path, 1);
  assert.deepEqual(await s.list(), [{ id: 'chat-1', app: 'workbuddy', title: 'One more', startedAt: iso(2), endedAt: null }]);
  await appendFile(path, over(0)); await s.age(path, 0);
  assert.deepEqual((await s.list()).map(i => [i.title, i.endedAt]), [['One more', iso(0)]], 'the title stays when only the end is new');
});

test('marks are found across read pieces and behind long output; a turn longer than the look-back still works', async () => {
  const s = await setup(), noise = event(3, 'agent_message', { message: 'x'.repeat(200_000) });
  const path = await s.codex(1, event(9, 'task_started') + noise.repeat(5), 1);
  assert.equal((await s.list())[0].startedAt, iso(9));
  await appendFile(path, noise.repeat(3) + event(0, 'task_complete')); await s.age(path, 0);
  assert.equal((await s.list())[0].endedAt, iso(0));
  await s.codex(2, event(300, 'task_started') + noise.repeat(90), 0);
  const long = (await s.list()).find(i => i.id === id(2)); assert.deepEqual([long.startedAt, long.endedAt], [null, null]);
});

test('older sessions only fill the list up to the limit; everything since the given time is told', async () => {
  const s = await setup(); for (let n = 1; n <= 6; n++) await s.codex(n, event(n * 60, 'task_started') + event(n * 60, 'task_complete'), n * 60);
  assert.equal((await s.list({ limit: 2, since: NOW - 4.5 * 3600_000 })).length, 4);
  assert.equal((await s.list({ limit: 2, since: NOW })).length, 2);
  assert.deepEqual(await outsideSessions({ env: { CODEX_HOME: '/nowhere', WORKBUDDY_HOME: '/nowhere' } }), { items: [] });
});

test('a file is judged only once its first line is whole, and a new turn longer than the look-back replaces the old end', async () => {
  const s = await setup(), whole = meta(1), noise = event(3, 'agent_message', { message: 'x'.repeat(200_000) });
  const path = await s.codex(1, '', 1); await writeFile(path, whole.slice(0, 60)); await s.age(path, 1); assert.deepEqual(await s.list(), []);
  await writeFile(path, whole); await s.age(path, 1); assert.deepEqual(await s.list(), [], 'no turn yet');
  await appendFile(path, noise); await s.age(path, 1); assert.deepEqual(await s.list(), [], 'still no turn');
  await appendFile(path, event(40, 'task_started') + event(35, 'task_complete')); await s.age(path, 1); assert.equal((await s.list())[0].endedAt, iso(35));
  await appendFile(path, event(30, 'task_started') + noise.repeat(90)); await s.age(path, 0);
  assert.deepEqual((await s.list()).map(i => [i.startedAt, i.endedAt]), [[null, null]]);
});
