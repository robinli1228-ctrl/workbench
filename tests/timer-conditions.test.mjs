// Condition timers (wb timer create with type "when"): Home has the role's device run a check command every few minutes,
// without a model, and wakes the role once when the condition is met, when the timer expires, or when the command cannot run.
// Limits keep them from becoming a loop, and a repeating timer that keeps failing pauses itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { ScheduledJobs } from '../src/scheduled-jobs.mjs';
import { TimerAgentActions } from '../src/timer-agent.mjs';
import { runTimerCheck, conditionOutcome, fullDeviceRole, CONDITION_LIMITS } from '../src/timer-check.mjs';
import { tr } from '../src/i18n.mjs';

const P = 'p1', START = new Date('2026-12-01T10:00:00Z');
const minutes = n => new Date(START.getTime() + n * 60000);

function env({ capable = true, online = true } = {}) {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', supervisorRoleId: 'sup' });
  db.put('workers', { id: 'w1', name: 'xxxxx', capabilities: capable ? { timerConditions: 1 } : {} });
  db.put('workspaces', { id: `${P}:w1`, projectId: P, nodeId: 'w1', localRoot: '/xxxxx/project' });
  for (const [id, name, extra] of [['sup', 'Supervisor', { systemSupervisor: true }], ['b', 'Builder', {}]])
    db.put('roles', { id, projectId: P, name, nodeId: 'w1', runtime: 'claude', model: 'm', enabled: true, ...extra });
  db.put('runs', { id: 'rb', projectId: P, roleId: 'b', roleSnapshot: db.get('roles', 'b'), nodeId: 'w1', workspace: '/xxxxx/project', status: 'running' });
  const rooms = new Rooms(db); rooms.touch = () => {};
  const state = { now: START, results: [], queries: [], online, changes: 0 };
  let settle = () => {};
  const query = async (target, action, input) => {
    state.queries.push({ target, action, input });
    const next = state.results.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const jobs = new ScheduledJobs(db, rooms, { clock: () => state.now, query, online: () => state.online, change: () => { state.changes++; settle(); } });
  const timers = new TimerAgentActions(db, jobs);
  /** Runs one scheduler pass and waits for a started check to finish. */
  const tick = async () => {
    const done = new Promise(resolve => { settle = resolve; });
    const before = state.queries.length;
    jobs.tick();
    if (state.queries.length > before) await done;
  };
  return { db, jobs, timers, state, tick, builder: db.get('runs', 'rb') };
}
const when = (extra = {}) => ({ requestId: `c-${Math.random()}`, name: 'Deploy up', description: 'run the smoke test', type: 'when', command: 'curl -fsS http://localhost:8080/health', ...extra });
const exit = (code, output = '') => ({ exitCode: code, signal: null, timedOut: false, output, outputHash: `h-${output}`, bytes: output.length });
const wakes = db => db.list('roomMessages').filter(m => m.scheduledJobId);

test('a role sets a condition timer: it checks on the run\'s device and folder, starting right away', () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when());
  assert.deepEqual({ ...job.schedule, expiresAt: undefined }, { type: 'when', command: 'curl -fsS http://localhost:8080/health', until: 'success', everyMinutes: 2, expiresAt: undefined, nodeId: 'w1', cwd: '/xxxxx/project' });
  assert.equal(job.schedule.expiresAt, minutes(360).toISOString());
  assert.equal(job.nextRunAt, START.toISOString());
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ until: 'maybe' })), /until/);
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ everyMinutes: 0 })), /everyMinutes/);
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ expiresInMinutes: 2000 })), /expiresInMinutes/);
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ command: ' ' })), /command/);
  // The page (no run) cannot set one, and an existing one cannot be changed.
  assert.throws(() => e.jobs.save(P, { name: 'x', description: 'x', roleId: 'b', type: 'when', command: 'true' }), new RegExp(tr('scheduledJobs.conditionRolesOnly').slice(0, 20).replace(/[()]/g, '.')));
  assert.throws(() => e.jobs.save(P, { id: job.id, revision: job.revision, name: 'x', description: 'x', roleId: 'b', type: 'interval', intervalMinutes: 5 }), /cannot be changed|不能修改/);
});

test('an old Worker cannot take condition timers', () => {
  const e = env({ capable: false });
  assert.throws(() => e.timers.execute(e.builder, 'create', when()), /too old|太旧/);
});

test('not met waits for the next check; met wakes the role once and the timer is gone', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when());
  e.state.results.push(exit(7, 'connection refused'));
  await e.tick();
  assert.deepEqual(e.state.queries[0], { target: { nodeId: 'w1', projectId: P }, action: 'timer_check', input: { command: job.schedule.command, cwd: '/xxxxx/project', timeoutMs: CONDITION_LIMITS.timeoutMs } });
  let stored = e.db.get('scheduledJobs', job.id);
  assert.equal(stored.lastCheck.exitCode, 7);
  assert.equal(stored.checking, null);
  assert.equal(stored.nextRunAt, minutes(2).toISOString());
  assert.equal(wakes(e.db).length, 0);
  // Not due yet: nothing runs.
  e.state.now = minutes(1); await e.tick();
  assert.equal(e.state.queries.length, 1);
  e.state.now = minutes(2); e.state.results.push(exit(0, 'ok'));
  await e.tick();
  const [message] = wakes(e.db);
  assert.match(message.text, /Deploy up/);
  assert.match(message.text, /run the smoke test/);
  assert.match(message.text, /exit code 0|退出码 0/);
  assert.equal(e.db.get('tasks', message.taskIds[0]).roleId, 'b');
  assert.equal(e.db.get('scheduledJobs', job.id), null);
  const occurrence = e.db.list('scheduledOccurrences').find(o => o.jobId === job.id);
  assert.equal(occurrence.kind, 'condition');
  assert.equal(occurrence.command, job.schedule.command);
});

test('a device that is away, too old or silent only delays the check', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when());
  e.state.online = false; await e.tick();
  assert.equal(e.state.queries.length, 0);
  assert.equal(e.db.get('scheduledJobs', job.id).lastCheck.state, 'offline');
  e.state.online = true; e.state.now = minutes(2);
  e.db.put('workers', { id: 'w1', name: 'xxxxx', capabilities: {} }); await e.tick();
  assert.equal(e.db.get('scheduledJobs', job.id).lastCheck.state, 'unsupported');
  e.db.put('workers', { id: 'w1', name: 'xxxxx', capabilities: { timerConditions: 1 } });
  e.state.now = minutes(4); e.state.results.push(new Error('timed out')); await e.tick();
  const stored = e.db.get('scheduledJobs', job.id);
  assert.equal(stored.lastCheck.state, 'unreachable');
  assert.equal(stored.nextRunAt, minutes(6).toISOString());
  assert.equal(wakes(e.db).length, 0);
});

test('a command that cannot run wakes the role at once and ends the timer', async () => {
  for (const result of [{ error: 'folder_unavailable', message: 'Folder is not authorized' }, exit(127, 'sh: gh: not found')]) {
    const e = env();
    const job = e.timers.execute(e.builder, 'create', when());
    e.state.results.push(result); await e.tick();
    const [message] = wakes(e.db);
    assert.match(message.text, /cannot run|无法执行/);
    assert.equal(e.db.get('scheduledJobs', job.id), null);
    assert.equal(e.db.list('scheduledOccurrences')[0].kind, 'condition_error');
  }
});

test('"change" compares successful checks only; "failure" fires on a non-zero exit; a timeout only waits', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when({ until: 'change', command: 'git ls-remote origin main' }));
  e.state.results.push(exit(1, 'fatal: unable to access')); await e.tick();
  assert.equal(e.db.get('scheduledJobs', job.id).baselineHash, null, 'a failing first check is no baseline');
  e.state.now = minutes(2); e.state.results.push(exit(0, 'abc')); await e.tick();
  assert.equal(e.db.get('scheduledJobs', job.id).baselineHash, 'h-abc');
  e.state.now = minutes(4); e.state.results.push(exit(128, 'fatal: network down')); await e.tick();
  e.state.now = minutes(6); e.state.results.push(exit(0, 'abc')); await e.tick();
  assert.equal(wakes(e.db).length, 0, 'a network blip is not a change');
  e.state.now = minutes(8); e.state.results.push(exit(0, 'def')); await e.tick();
  assert.equal(wakes(e.db).length, 1);
  assert.equal(conditionOutcome('failure', exit(0)), 'wait');
  assert.equal(conditionOutcome('failure', exit(1)), 'fire');
  assert.equal(conditionOutcome('success', { ...exit(0), timedOut: true }), 'wait');
  assert.equal(conditionOutcome('change', exit(0, 'x'), null), 'wait');
});

test('an expired timer wakes the role with the last check, without running the command again', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when({ expiresInMinutes: 5 }));
  e.state.results.push(exit(1, 'pending')); await e.tick();
  e.state.now = minutes(6); await e.tick();
  assert.equal(e.state.queries.length, 1);
  const [message] = wakes(e.db);
  assert.match(message.text, /expired|到期/);
  assert.match(message.text, /exit code 1|退出码 1/);
  assert.match(message.text, /pending/);
  assert.equal(e.db.get('scheduledJobs', job.id), null);
});

test('a check left unanswered (Home restarted) is started again; a paused timer is not checked', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when());
  e.db.put('scheduledJobs', { ...e.db.get('scheduledJobs', job.id), checking: { id: 'lost', at: START.toISOString() } });
  e.state.now = minutes(0.5); await e.tick();
  assert.equal(e.state.queries.length, 0, 'a recent check is still awaited');
  e.state.now = minutes(2); e.state.results.push(exit(1)); await e.tick();
  assert.equal(e.state.queries.length, 1);
  const paused = e.timers.execute(e.builder, 'pause', { id: job.id });
  e.state.now = minutes(10); await e.tick();
  assert.equal(e.state.queries.length, 1);
  const resumed = e.timers.execute(e.builder, 'resume', { id: paused.id });
  assert.equal(resumed.nextRunAt, minutes(10).toISOString());
});

test('limits: five per chat, and re-arming the same condition stops after three wakes until a person writes', async () => {
  const e = env();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(e.timers.execute(e.builder, 'create', when({ command: `test -f done-${i}` })).id);
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ command: 'true' })), /already has 5|已有 5/);
  for (const id of ids) e.timers.execute(e.builder, 'delete', { id });
  for (let round = 0; round < 3; round++) {
    e.timers.execute(e.builder, 'create', when());
    e.state.results.push(exit(0)); e.state.now = minutes(round * 10); await e.tick();
  }
  assert.equal(wakes(e.db).length, 3);
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ command: 'curl   -fsS http://localhost:8080/health' })), /3 times|3 次/);
  // Another command is a new condition; a person's message starts the count again.
  assert.ok(e.timers.execute(e.builder, 'create', when({ command: 'test -f other' })));
  e.db.put('roomMessages', { id: 'h1', projectId: P, sender: 'human', text: 'keep waiting', taskIds: [], createdAt: minutes(25).toISOString() });
  e.state.now = minutes(26);
  assert.ok(e.timers.execute(e.builder, 'create', when()));
});

test('limits: twelve condition wakes an hour per chat', () => {
  const e = env();
  for (let i = 0; i < 12; i++) e.db.put('scheduledOccurrences', { id: `o${i}`, projectId: P, conversationId: P, jobId: `j${i}`, kind: 'condition', roleId: 'sup', command: `c${i}`, status: 'queued', taskIds: [], createdAt: minutes(-30).toISOString() });
  assert.throws(() => e.timers.execute(e.builder, 'create', when()), /12/);
  e.state.now = minutes(31);
  assert.ok(e.timers.execute(e.builder, 'create', when()));
});

test('a repeating timer that failed three times in a row pauses itself and says so without waking anyone', () => {
  const e = env();
  const job = e.jobs.save(P, { name: 'Nightly', description: 'run the report', roleId: 'b', type: 'interval', intervalMinutes: 5 });
  for (let i = 1; i <= 3; i++) e.db.put('scheduledOccurrences', { id: `f${i}`, projectId: P, conversationId: P, jobId: job.id, status: 'failed', taskIds: [], createdAt: minutes(i).toISOString() });
  e.state.now = minutes(6); e.jobs.tick();
  const paused = e.db.get('scheduledJobs', job.id);
  assert.equal(paused.enabled, false);
  assert.ok(paused.autoPausedAt);
  const notice = e.db.list('roomMessages').find(m => m.kind === 'timer_paused');
  assert.match(notice.text, /Nightly/);
  assert.deepEqual(notice.taskIds, []);
  assert.equal(notice.sender, 'system');
  assert.equal(wakes(e.db).length, 0);
  // Resuming starts the count afresh: the next run is dispatched.
  e.state.now = minutes(7);
  const resumed = e.jobs.pause(P, job.id, true);
  assert.equal(resumed.autoPausedAt, null);
  e.state.now = minutes(11); e.jobs.tick();
  assert.equal(wakes(e.db).length, 1);
  assert.equal(e.db.get('scheduledJobs', job.id).enabled, true);
});

test('the Worker runs the check: exit code, bounded output, a timeout that stops child processes, a missing folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-timer-'));
  try {
    const ok = await runTimerCheck({ command: 'printf hello; exit 3', cwd: dir });
    assert.equal(ok.exitCode, 3);
    assert.equal(ok.output, 'hello');
    assert.match(ok.outputHash, /^[0-9a-f]{64}$/);
    const big = await runTimerCheck({ command: 'head -c 10000 /dev/zero | tr "\\0" a; echo END', cwd: dir, maxBytes: 100 });
    assert.equal(big.output.length, 100);
    assert.ok(big.output.endsWith('END\n'));
    assert.equal(big.bytes, 10004);
    const started = Date.now();
    const slow = await runTimerCheck({ command: 'sleep 20 & sleep 20', cwd: dir, timeoutMs: 300 });
    assert.equal(slow.timedOut, true);
    assert.ok(Date.now() - started < 5000);
    const missing = await runTimerCheck({ command: 'true', cwd: join(dir, 'gone') });
    assert.equal(missing.error, 'spawn_failed');
    // The Worker's control-plane token never reaches the command.
    const env = await runTimerCheck({ command: 'printf "%s" "${WORKER_TOKEN:-none}"', cwd: dir, env: { ...process.env, WORKER_TOKEN: 'secret' } });
    assert.equal(env.output, 'none');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('help and rules name type when; the timer rule still drops for Workers without timer tools', async () => {
  for (const language of ['en', 'zh']) {
    const { default: table } = await import(`../src/locales/${language}.mjs`);
    const values = Object.values(table).filter(value => typeof value === 'string');
    assert.ok(values.some(value => value.includes('"type":"when"')), `${language} help shows a when example`);
    const rule = values.find(value => /^(Use wb timer only when given an explicit wall-clock time or recurrence requirement; |只有收到明确的墙钟时间\/周期需求才用 wb timer；).*type when/m.test(value));
    assert.ok(rule, `${language} scheduling rule mentions type when and keeps its prefix`);
  }
});

test('only a role with the device\'s full rights may set one, only for itself, and narrowing its rights stops the timer', async () => {
  const e = env();
  e.db.put('roles', { ...e.db.get('roles', 'b'), runtime: 'codex', permissionScope: 'project' });
  const sandboxed = { ...e.builder, roleSnapshot: e.db.get('roles', 'b'), permissionScope: 'project' };
  assert.throws(() => e.timers.execute(sandboxed, 'create', when()), /device permission|设备权限/);
  e.db.put('roles', { ...e.db.get('roles', 'b'), runtime: 'codex', permissionScope: null, mode: 'workspace-write' });
  assert.throws(() => e.timers.execute({ ...e.builder, permissionScope: null }, 'create', when()), /device permission|设备权限/, 'a legacy Codex sandbox');
  e.db.put('roles', { ...e.db.get('roles', 'b'), runtime: 'claude' });
  e.db.put('tasks', { id: 'tr', projectId: P, roleId: 'b', mode: 'read-only', status: 'in_progress' });
  assert.throws(() => e.timers.execute({ ...e.builder, taskId: 'tr' }, 'create', when()), /device permission|设备权限/, 'a read-only turn');
  assert.throws(() => e.timers.execute({ ...e.builder, reviewGuarded: true }, 'create', when()), /device permission|设备权限/, 'a review turn');
  const sup = { id: 'rs', projectId: P, roleId: 'sup', roleSnapshot: e.db.get('roles', 'sup'), nodeId: 'w1', workspace: '/xxxxx/project' };
  assert.throws(() => e.timers.execute(sup, 'create', when({ roleId: 'b' })), /only wake the role that sets it|只能叫醒设置它的角色/);
  assert.ok(e.timers.execute(sup, 'create', when()));
  // Rights narrowed after the timer was set: the next pass ends it without running the command.
  const job = e.timers.execute(e.builder, 'create', when({ command: 'test -f x' }));
  e.db.put('roles', { ...e.db.get('roles', 'b'), runtime: 'codex', permissionScope: 'project' });
  const before = e.state.queries.length;
  e.jobs.tick();
  assert.equal(e.db.get('scheduledJobs', job.id), null);
  assert.equal(e.state.queries.filter(q => q.input.command === 'test -f x').length, 0);
  assert.match(wakes(e.db).find(m => m.scheduledJobId === job.id).text, /no longer has device permission|不再有设备权限/);
  assert.ok(e.state.queries.length >= before);
  assert.equal(fullDeviceRole({ runtime: 'codex', mode: 'danger-full-access' }), true);
  assert.equal(fullDeviceRole({ runtime: 'grok' }), true);
  assert.equal(fullDeviceRole({ runtime: 'claude', mode: 'read-only' }), false);
});

test('a paused condition timer ends quietly at its expiry; resuming a running one does not start a second check', async () => {
  const e = env();
  const job = e.timers.execute(e.builder, 'create', when({ expiresInMinutes: 5, enabled: false }));
  assert.equal(job.enabled, true, 'condition timers are created running');
  e.state.results.push(exit(1)); await e.tick();
  e.state.now = minutes(1);
  e.db.put('scheduledJobs', { ...e.db.get('scheduledJobs', job.id), checking: { id: 'busy', at: minutes(1).toISOString() } });
  e.timers.execute(e.builder, 'resume', { id: job.id });
  assert.equal(e.db.get('scheduledJobs', job.id).checking.id, 'busy', 'resume of a running timer keeps its check');
  e.db.put('scheduledJobs', { ...e.db.get('scheduledJobs', job.id), checking: null });
  e.timers.execute(e.builder, 'pause', { id: job.id });
  e.state.now = minutes(6); await e.tick();
  assert.equal(e.db.get('scheduledJobs', job.id), null);
  assert.equal(wakes(e.db).length, 0);
});

test('rewording the command does not dodge the count: six condition wakes per role until a person writes', async () => {
  const e = env();
  for (let i = 0; i < 6; i++) {
    e.timers.execute(e.builder, 'create', when({ command: `test -f ready #${i}` }));
    e.state.results.push(exit(0)); e.state.now = minutes(i * 10); await e.tick();
  }
  assert.throws(() => e.timers.execute(e.builder, 'create', when({ command: 'test -f ready #7' })), /6 times|6 次/);
});

test('editing an auto-paused timer back on runs it; the pause notice refreshes the open chat', () => {
  const e = env();
  let touched = 0; e.jobs.rooms.touch = () => { touched++; };
  const job = e.jobs.save(P, { name: 'Nightly', description: 'run the report', roleId: 'b', type: 'interval', intervalMinutes: 5 });
  for (let i = 1; i <= 3; i++) e.db.put('scheduledOccurrences', { id: `f${i}`, projectId: P, conversationId: P, jobId: job.id, status: 'failed', taskIds: [], createdAt: minutes(i).toISOString() });
  e.state.now = minutes(6); e.jobs.tick();
  assert.equal(touched, 1);
  const paused = e.db.get('scheduledJobs', job.id);
  e.state.now = minutes(7);
  const edited = e.jobs.save(P, { id: job.id, revision: paused.revision, name: 'Nightly', description: 'run the fixed report', roleId: 'b', type: 'interval', intervalMinutes: 5, enabled: true });
  assert.equal(edited.autoPausedAt, null);
  assert.ok(edited.resumedAt);
  e.state.now = minutes(8); e.jobs.tick();
  assert.equal(e.db.get('scheduledJobs', job.id).enabled, true);
  assert.equal(wakes(e.db).length, 1, 'the fixed timer ran instead of pausing again');
});

test('the Worker check: stderr in order, background jobs do not hold it, runaway output and control characters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-timer-'));
  try {
    const hashes = new Set();
    for (let i = 0; i < 20; i++) hashes.add((await runTimerCheck({ command: 'echo a; echo b >&2; echo c; echo d >&2', cwd: dir })).outputHash);
    assert.equal(hashes.size, 1);
    const started = Date.now();
    const background = await runTimerCheck({ command: 'sleep 20 & echo ok', cwd: dir });
    assert.deepEqual([background.exitCode, background.timedOut, background.output], [0, false, 'ok\n']);
    assert.ok(Date.now() - started < 3000);
    assert.equal((await runTimerCheck({ command: 'yes', cwd: dir, totalBytes: 100000 })).error, 'output_too_large');
    assert.equal((await runTimerCheck({ command: 'printf "\\033[31mred\\033[0m\\000!"', cwd: dir })).output, 'red!');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
