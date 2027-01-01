// A saved Codex thread is opened without its turns: nobody reads them, and a long thread's are many megabytes per message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { CodexSession, withoutTurns } from '../src/codex.mjs';
import { NativeCodexSession } from '../src/native-turn-sessions.mjs';
import { SideCodexSession } from '../src/native-side-ask.mjs';

const ID = '01a11e54-0000-7000-8000-00000000c0de';
/** Records every request; `answer` may throw to stand for a refusal. */
function recorded(session, answer = (method, params) => ({ thread: { id: method === 'thread/fork' ? 'forked' : params.threadId || 'fresh' } })) {
  const calls = [];
  session.request = async (method, params) => { calls.push({ method, params }); return answer(method, params); };
  return calls;
}
const opened = calls => calls.filter(call => call.method !== 'thread/unsubscribe');

test('every way to open a saved thread leaves the turns out, a new thread is asked for as before', async () => {
  const base = { cwd: tmpdir(), model: 'm', emit: () => {}, env: {} };
  const role = new CodexSession({ ...base, resumeSessionId: ID, minimalInstructions: true, roleInstructions: 'r' });
  role.threadId = ID;
  const roleCalls = recorded(role);
  await role.openThread();
  assert.deepEqual(roleCalls.map(call => call.method), ['thread/unsubscribe', 'thread/resume'], 'a warm role still reloads, so this turn\'s environment applies');
  assert.equal(roleCalls[1].params.excludeTurns, true);
  assert.equal(roleCalls[1].params.model, 'm', 'the turn\'s own settings travel along');

  const page = new NativeCodexSession({ ...base, writableRoots: [tmpdir()], resumeSessionId: ID }), pageCalls = recorded(page);
  await page.openThread();
  assert.equal(pageCalls[0].params.excludeTurns, true);
  // With a bridge the shell gets `wb`, in the Worker's language when it is known.
  const shell = async env => { const s = new NativeCodexSession({ ...base, env, writableRoots: [tmpdir()], resumeSessionId: ID }), calls = recorded(s);await s.openThread();return calls[0].params.config; };
  assert.equal((await shell({ WB_BRIDGE: '/b', PATH: '/p', WB_LANGUAGE: 'zh' }))['shell_environment_policy.set.WB_LANGUAGE'], 'zh');
  assert.equal('shell_environment_policy.set.WB_LANGUAGE' in await shell({ WB_BRIDGE: '/b', PATH: '/p' }), false);

  const side = new SideCodexSession({ ...base, writableRoots: [], forkFrom: ID }), sideCalls = recorded(side);
  assert.equal((await side.openThread()).id, 'forked');
  assert.deepEqual([sideCalls[0].method, sideCalls[0].params.excludeTurns], ['thread/fork', true]);

  // Later questions of the same side conversation resume its fork.
  const again = new SideCodexSession({ ...base, writableRoots: [], resumeSessionId: 'forked' }), againCalls = recorded(again);
  await again.openThread();
  assert.deepEqual([againCalls[0].method, againCalls[0].params.excludeTurns], ['thread/resume', true]);

  const fresh = new CodexSession(base), freshCalls = recorded(fresh);
  await fresh.openThread();
  assert.deepEqual([freshCalls[0].method, 'excludeTurns' in freshCalls[0].params], ['thread/start', false]);
});

test('an older Codex that refuses the field is asked again without it; any other failure stands', async () => {
  const session = new CodexSession({ cwd: tmpdir(), model: 'm', emit: () => {}, env: {}, resumeSessionId: ID });
  const calls = recorded(session, (method, params) => {
    if (params.excludeTurns) throw new Error('thread/resume.excludeTurns requires experimentalApi capability');
    return { thread: { id: ID } };
  });
  assert.equal((await session.openThread()).id, ID);
  assert.deepEqual(opened(calls).map(call => Boolean(call.params.excludeTurns)), [true, false]);

  let asked = 0;
  await assert.rejects(withoutTurns({ request: async () => { asked++; throw new Error('no rollout found for thread id'); } }, 'thread/resume', { threadId: ID }), /no rollout/);
  assert.equal(asked, 1);
});
