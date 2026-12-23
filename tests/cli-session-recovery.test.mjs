// Before a role's turn starts, Workbench makes sure no older CLI process still writes the same native session. These checks cover
// which finished turns that reads, and when Home starts a turn without asking the Worker first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.mjs';
import { CliSessionRecovery } from '../src/cli-session-recovery.mjs';
import { CliRecoveryHome } from '../src/cli-session-recovery-home.mjs';

const uid = process.getuid?.() ?? 0;
const binding = { taskId: 't', projectId: 'p', roleId: 'r', roleSessionId: 's', nativeSessionId: 'n', runId: 'next' };
const proof = pid => ({ pid, start: `start-${pid}`, uid, pgid: pid, projectId: 'p', roleId: 'r', roleSessionId: 's', runtime: 'claude', nativeSessionId: 'n' });
const run = (id, fields = {}) => ({ id, projectId: 'p', roleId: 'r', roleSessionId: 's', nativeSession: { id: 'n', runtime: 'claude' }, status: 'succeeded',
  pid: null, previousPid: 7, processIdentity: proof(7), driverState: 'exited', processSettled: true, runtimeRetained: false, ...fields });
const recovery = (db, options = {}) => new CliSessionRecovery({ db, warmSessions: { owns: () => false }, activeSessions: new Map(), emit() {}, ...options });

test('leaving out finished turns never hides a process the full history would have shown', () => {
  const combinations = {
    status: ['succeeded', 'interrupted', 'running'], driverState: ['exited', undefined], processSettled: [true, false, undefined],
    runtimeRetained: [false, true, undefined], pid: [null, undefined, 7], previousPid: [7, 8, undefined], processIdentity: [proof(7), undefined],
    driverStopProcesses: [undefined, [], [proof(9)]]
  };
  let cases = [{}];
  for (const [key, values] of Object.entries(combinations)) cases = cases.flatMap(fields => values.map(value => ({ ...fields, [key]: value })));
  const db = new Store(':memory:');
  // Every process of the turn is still alive, and one more member of its process group.
  const identity = pid => [7, 9, 11].includes(pid) ? { pid, start: `start-${pid}`, uid, pgid: pid === 11 ? 7 : pid } : null;
  const inspect = (service, records) => service.inspect(binding, { records, readOnly: true, identity, rows: () => [[7, 1, 7], [9, 7, 9], [11, 1, 7]] });
  const service = recovery(db);
  let left = 0;
  for (const fields of cases) {
    const record = run('old', fields);
    db.put('runs', record);
    const found = service.records(binding);
    left += found.length ? 0 : 1;
    assert.deepEqual(inspect(service, found), inspect(service, [record]), JSON.stringify(fields));
  }
  assert.ok(left > 0, 'cleanly ended turns are not read');
});

test('only this session\'s turns are read, all of them, whatever the length of its history', () => {
  const db = new Store(':memory:');
  for (let i = 0; i < 300; i++) db.put('runs', run(`done-${i}`));
  for (let i = 0; i < 150; i++) db.put('runs', run(`open-${i}`, { pid: 100 + i, runtimeRetained: true, processSettled: false }));
  db.put('runs', run('next', { status: 'starting', pid: 7 }));
  db.put('runs', run('other-role', { roleId: 'x', pid: 7 }));
  db.put('runs', run('other-project', { projectId: 'x', pid: 7 }));
  db.put('runs', run('other-native', { nativeSession: { id: 'x', runtime: 'claude' }, pid: 7 }));
  db.put('runs', run('other-session', { roleSessionId: 'x', pid: 7 }));
  db.put('runs', run('legacy', { roleSessionId: null, pid: 7 }));
  assert.deepEqual(recovery(db).records(binding).map(r => r.id), [...Array.from({ length: 150 }, (_, i) => `open-${i}`), 'legacy']);
  // Without a native session id only the named earlier run counts.
  assert.deepEqual(recovery(db).records({ ...binding, nativeSessionId: null, priorRunId: 'done-3' }).map(r => r.id), ['done-3']);
  assert.deepEqual(recovery(db).records({ ...binding, nativeSessionId: null, priorRunId: 'other-role' }), []);
  assert.throws(() => recovery(db).records({ ...binding, taskId: null }));
});

function home(prior, record) {
  const db = new Store(':memory:'), asked = [];
  db.put('projects', { id: 'p', name: 'Demo' });
  db.put('workers', { id: 'w', capabilities: { cliRecovery: 1 } });
  db.put('roles', { id: 'r', projectId: 'p', nodeId: 'w', name: 'Builder', runtime: 'claude', enabled: true });
  db.put('roleSessions', { id: 's', projectId: 'p', conversationId: 'p', roleId: 'r', nodeId: 'w', runtime: 'claude', status: 'idle', nativeSessionId: 'n', lastRunId: 'old' });
  db.put('runs', { ...run('old', { nodeId: 'w' }), ...prior });
  const task = db.put('tasks', { id: 't', projectId: 'p', conversationId: 'p', roleId: 'r', assignedRoleId: 'r', nodeId: 'w', origin: 'chat', status: 'ready', roleSnapshot: { id: 'r', nodeId: 'w', runtime: 'claude', enabled: true } });
  if (record) db.put('cliRecoveries', { id: 't', taskId: 't', projectId: 'p', ...record });
  const service = new CliRecoveryHome({ db, online: () => true, change() {}, query: async (_, action) => { asked.push(action); return { state: 'ready', canStop: false, fingerprint: 'f', processes: [] }; } });
  return { service, task, asked, db };
}

test('after a cleanly ended turn the next one starts without asking the Worker first', () => {
  for (const prior of [{}, { status: 'failed' }, { status: 'interrupted' }, { processSettled: undefined }, { runtimeRetained: true, processSettled: false, pid: 7, driverState: undefined }]) {
    const { service, task, asked } = home(prior);
    assert.ok(service.binding(task), 'the session has something to recover');
    assert.equal(service.scheduleReason(task, new Set()), null, JSON.stringify(prior));
    assert.deepEqual(asked, []);
  }
});

test('a turn that did not end cleanly is still checked before the next one starts', async () => {
  // The second: the CLI itself exited, but nobody confirmed that nothing it started is left.
  for (const prior of [{ controlLost: true, status: 'interrupted' }, { status: 'interrupted', driverState: undefined }, { processSettled: undefined, runtimeRetained: undefined, driverState: undefined }]) {
    const { service, task, asked, db } = home(prior);
    assert.ok(service.scheduleReason(task, new Set()), JSON.stringify(prior));
    assert.deepEqual(asked, ['cli_session_check']);
    await service.pending.get('t');
    assert.equal(db.get('cliRecoveries', 't').state, 'ready');
    assert.equal(service.scheduleReason(task, new Set()), null, 'the answer lets it start');
  }
});

test('a task the Worker already found blocked keeps waiting for that answer', () => {
  const { service, task } = home({}, { state: 'waiting', reason: 'The old CLI is still working.', binding: {}, checkedAt: new Date().toISOString() });
  assert.equal(service.scheduleReason(task, new Set()), 'The old CLI is still working.');
});

test('a later message never overtakes one that waits for the same session', () => {
  const { service, task, asked, db } = home({}, { state: 'waiting', reason: 'The old CLI is still working.', binding: {}, checkedAt: new Date().toISOString() });
  const later = db.put('tasks', { ...task, id: 't2' }), checked = new Set();
  assert.ok(service.scheduleReason(task, checked));
  assert.ok(service.scheduleReason(later, checked), 'the later one waits too');
  // Another turn ran meanwhile and closed the question: the first message starts, not a new wait.
  db.put('cliRecoveries', { ...db.get('cliRecoveries', 't'), state: 'resolved' });
  assert.equal(service.scheduleReason(task, new Set()), null);
  assert.deepEqual(asked, ['cli_session_check']);
});

test('a continuation is judged by the last turn in the session, not by the turn it continues', () => {
  const { service, task, asked, db } = home({});
  db.put('runs', run('lost', { nodeId: 'w', status: 'interrupted', controlLost: true }));
  db.put('roleSessions', { ...db.get('roleSessions', 's'), lastRunId: 'lost' });
  assert.ok(service.scheduleReason(db.put('tasks', { ...task, continuationRunId: 'old' }), new Set()));
  assert.deepEqual(asked, ['cli_session_check']);
});

test('the Worker checks when the launch arrives and once more right before input', () => {
  const source = readFileSync(new URL('../src/worker.mjs', import.meta.url), 'utf8');
  const checks = [...source.matchAll(/await checkNativeDriver\(m,reservation\);/g)].map(match => match.index);
  assert.equal(checks.length, 2);
  assert.ok(checks[0] < source.indexOf("emit(c.runId, 'status', { status: 'starting' });"));
  assert.ok(checks[1] < source.indexOf('session.start(input.prompt)') && checks[1] > source.indexOf("reservation.read('take retained CLI'"));
});
