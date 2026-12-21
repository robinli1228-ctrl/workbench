// A chat turn that stops because its CLI's quota ran out carries on by itself after the reset: a one-time job, listed with
// the other scheduled jobs, asks the same role in the same chat to finish. Only when the reset time is known; calls,
// background turns and passing 429s are left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { ScheduledJobs } from '../src/scheduled-jobs.mjs';
import { quotaResetAt, quotaFailure, cliFailureText } from '../src/cli-availability.mjs';
import { tr } from '../src/i18n.mjs';

const P = 'p1', NOW = Date.parse('2026-12-20T08:00:00.000Z'), RESET = '2026-12-20T10:00:00.000Z';
const window = (remainingPercent, resetsAt = RESET) => ({ usedPercent: 100 - remainingPercent, remainingPercent, resetsAt, checkedAt: '2026-12-20T07:59:00.000Z' });
function env({ quota = { fiveHour: window(0), weekly: window(40, '2026-12-24T00:00:00.000Z') } } = {}) {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', supervisorRoleId: 'sup' });
  db.put('workspaces', { id: `${P}:w1`, projectId: P, nodeId: 'w1', localRoot: '/xxxxx' });
  db.put('workers', { id: 'w1', name: 'Mac', runtimes: [{ type: 'claude', supported: true, available: true, quota }] });
  for (const [id, name, extra] of [['sup', 'Supervisor', { systemSupervisor: true }], ['b', 'Builder', {}]])
    db.put('roles', { id, projectId: P, name, nodeId: 'w1', runtime: 'claude', model: 'm', mode: 'workspace-write', enabled: true, configured: true, ...extra });
  const rooms = new Rooms(db); rooms.touch = () => {};
  let now = new Date(NOW);
  const jobs = new ScheduledJobs(db, rooms, { clock: () => now });
  const turn = (id, { error = 'Claude AI usage limit reached', status = 'failed', task = {}, source = {} } = {}) => {
    db.put('roomMessages', { id: `m-${id}`, projectId: P, sender: 'human', text: 'build it', taskIds: [`t-${id}`], ...source });
    db.put('tasks', { id: `t-${id}`, projectId: P, origin: 'chat', roleId: 'b', roleSnapshot: db.get('roles', 'b'), prompt: 'build it', sourceMessageId: `m-${id}`, status: 'failed', ...task });
    return db.put('runs', { id, projectId: P, taskId: `t-${id}`, roleId: 'b', roleSnapshot: db.get('roles', 'b'), nodeId: 'w1', sourceMessageId: `m-${id}`, status, error, lastSeq: 1 });
  };
  const continuations = () => db.list('scheduledJobs').filter(job => job.autoContinue);
  return { db, rooms, jobs, turn, continuations, at: value => { now = new Date(value); } };
}

test('a chat turn stopped by a used-up quota is set to carry on two minutes after the reset, and its failure says so', () => {
  const { db, rooms, jobs, turn, continuations } = env();
  const run = turn('r1');
  const job = jobs.continueAfterQuota(run);
  assert.equal(job.schedule.type, 'once'); assert.equal(job.nextRunAt, '2026-12-20T10:02:00.000Z');
  assert.deepEqual([job.roleId, job.conversationId, job.autoContinue.runId, job.name], ['b', P, 'r1', tr('scheduledJobs.quotaContinueName')]);
  rooms.complete(db.get('runs', 'r1'));
  assert.match(db.get('roomMessages', 'result-r1').text, new RegExp(tr('rooms.quotaContinueAt', { time: 'X' }).split('X')[1].slice(0, 12)));
  // Another stopped turn of the same role in the same chat shares the one continuation.
  assert.equal(jobs.continueAfterQuota(turn('r2')), null); assert.equal(continuations().length, 1);
});

test('the continuation fires once at its time, to the same role, even while the device still reports the quota used up', () => {
  const { db, jobs, turn, continuations, at } = env();
  jobs.continueAfterQuota(turn('r1'));
  at('2026-12-20T10:01:00.000Z'); assert.equal(jobs.tick(), false, 'not before its time');
  at('2026-12-20T10:03:00.000Z'); assert.equal(jobs.tick(), true);
  const posted = db.list('roomMessages').find(message => message.scheduledJobId);
  assert.ok(posted, 'the reminder was posted'); assert.match(posted.text, new RegExp(tr('scheduledJobs.quotaContinueText').slice(0, 10)));
  assert.equal(db.get('tasks', posted.taskIds[0]).roleId, 'b');
  assert.equal(continuations().length, 0, 'a fired one-time job leaves the list');
  // The continuation stops at the quota again right away (a stale reset): it is not sent round again within ten minutes.
  assert.equal(jobs.continueAfterQuota(turn('r9', { error: "You've hit your 5-hour limit · resets 10:05am (UTC)" }), { previous: { status: 'running' } }), null);
  // A later event of the same run (its process exiting, a resent event) comes after it ended: nothing new.
  assert.equal(jobs.continueAfterQuota(db.get('runs', 'r1'), { previous: db.get('runs', 'r1') }), null); assert.equal(continuations().length, 0);
});

test('deleting or editing the continuation keeps it called off or marked', () => {
  const { db, jobs, turn, continuations } = env();
  const job = jobs.continueAfterQuota(turn('r1'), { previous: { status: 'running' } });
  const edited = jobs.save(P, { ...job, description: 'Finish the editor.' });
  assert.equal(edited.autoContinue.runId, 'r1', 'an edit keeps the mark, so the one-per-chat rule still sees it');
  assert.equal(jobs.continueAfterQuota(turn('r2'), { previous: { status: 'running' } }), null);
  jobs.remove(P, job.id);
  assert.equal(jobs.continueAfterQuota(db.get('runs', 'r1'), { previous: db.get('runs', 'r1') }), null, 'an hour later its process exits: still off');
  assert.equal(continuations().length, 0);
});

test('a failure that reached Home late is read as of the device, and a reset already past carries on shortly', () => {
  const { jobs, turn, at } = env({ quota: {} });
  at('2026-12-20T10:30:00.000Z');
  const job = jobs.continueAfterQuota(turn('r1', { error: "You've hit your 5-hour limit · resets 2am (America/Los_Angeles)" }), { previous: { status: 'running' }, failedAt: Date.parse('2026-12-20T08:00:00.000Z') });
  assert.equal(job.nextRunAt, '2026-12-20T10:31:00.000Z', '2am in Los Angeles (10:00Z) has passed: one minute from now, not tomorrow');
  assert.equal(quotaResetAt({ runtimes: [{ type: 'claude', quota: { fiveHour: window(0, '2026-12-20T07:00:00.000Z') } }] }, 'claude', 'usage limit reached', NOW), null, 'a used-up window already past is an old sample');
});

test('a user\'s chat work resumed after a wait still counts; a resumed role call does not', () => {
  const { db, jobs, turn } = env();
  db.put('coordinationRequests', { id: 'task:t-r1', projectId: P });
  db.put('coordinationRequests', { id: 'resume:abc', projectId: P, continuationOf: 'task:t-r1' });
  assert.equal(jobs.continueAfterQuota(turn('r1', { task: { requestId: 'resume:abc' } }))?.autoContinue.runId, 'r1');
  const other = env();
  other.db.put('coordinationRequests', { id: 'r0:c-1', projectId: P });
  other.db.put('coordinationRequests', { id: 'resume:def', projectId: P, continuationOf: 'r0:c-1' });
  assert.equal(other.jobs.continueAfterQuota(other.turn('r1', { task: { requestId: 'resume:def' } })), null);
});

test('nothing is set without a known reset, for other failures, for calls and for background turns', () => {
  const cases = [
    ['a passing 429 with no used-up window', { quota: { fiveHour: window(60) } }, {}],
    ['another error', {}, { error: 'context window exceeded' }],
    ['a stopped turn', {}, { status: 'interrupted' }],
    ['a role\'s wb call', {}, { task: { requestId: 'r0:c-1' } }],
    ['a background supervisor check', {}, { task: { backgroundFollowup: true } }],
    ['an internal source message', {}, { source: { visibility: 'internal' } }]
  ];
  for (const [name, options, run] of cases) {
    const { jobs, turn, continuations } = env(options);
    assert.equal(jobs.continueAfterQuota(turn('r1', run)), null, name); assert.equal(continuations().length, 0, name);
  }
  // A chat message's own task keeps its call ID `task:<id>` and still counts.
  const { jobs, turn } = env();
  assert.equal(jobs.continueAfterQuota(turn('r1', { task: { requestId: 'task:t-r1' } }))?.autoContinue.runId, 'r1');
});

test('Claude\'s current limit wording reads as a used-up quota', () => {
  for (const text of ["You've hit your 5-hour limit · resets 4:10am (America/Los_Angeles)", "You've hit your session limit · resets 11:20pm (America/Los_Angeles)", "You've hit your weekly limit", "You've hit your limit", 'Claude AI usage limit reached|1766000000'])
    assert.ok(quotaFailure(text), text);
  assert.match(cliFailureText("You've hit your 5-hour limit · resets 4:10am (America/Los_Angeles)"), new RegExp(tr('cliAvailability.failedQuota').slice(0, 6)));
  assert.equal(quotaFailure('context window exceeded'), false);
});

test('the reset comes from the CLI\'s own message or the latest used-up window', () => {
  const worker = quota => ({ runtimes: [{ type: 'claude', quota }] });
  assert.equal(quotaResetAt(worker({ fiveHour: window(0), weekly: window(0, '2026-12-22T00:00:00.000Z') }), 'claude', '', NOW), Date.parse('2026-12-22T00:00:00.000Z'));
  assert.equal(quotaResetAt(worker({ fiveHour: window(30) }), 'claude', 'usage limit reached', NOW), null);
  assert.equal(quotaResetAt(worker({ fiveHour: window(0, '2026-12-20T07:00:00.000Z') }), 'claude', '', NOW), null, 'a reset already past');
  const epoch = Math.floor(Date.parse('2026-12-20T13:00:00.000Z') / 1000);
  assert.equal(quotaResetAt(null, 'claude', `Claude AI usage limit reached|${epoch}`, NOW), epoch * 1000);
  // Claude's wording as recorded from real runs; NOW is midnight in Los Angeles.
  const stated = text => new Date(quotaResetAt(null, 'claude', text, NOW)).toISOString();
  assert.equal(stated("You've hit your 5-hour limit · resets 4:10am (America/Los_Angeles) (error type rate_limit, HTTP 429)"), '2026-12-20T12:10:00.000Z');
  assert.equal(stated("You've hit your session limit · resets 3:50am (America/Los_Angeles)"), '2026-12-20T11:50:00.000Z');
  assert.equal(quotaResetAt(null, 'claude', "You've hit your session limit · resets 10:50pm (America/Los_Angeles)", NOW), null,
    'a session window cannot be 23 hours away: that was 10:50pm yesterday, long past');
  assert.equal(stated("You've hit your weekly limit · resets Dec 22, 9am (Asia/Shanghai)"), '2026-12-22T01:00:00.000Z');
  assert.equal(stated('resets 12pm (UTC)'), '2026-12-20T12:00:00.000Z', 'noon');
  assert.equal(stated('resets 12am (Australia/Sydney)'), '2026-12-20T13:00:00.000Z', 'midnight in Sydney (summer time) is five hours ahead');
  assert.equal(stated('resets 7:59am (UTC)'), '2026-12-20T07:59:00.000Z', 'a minute before the failure (clocks apart): today, not tomorrow');
  assert.equal(quotaResetAt(null, 'claude', 'resets 9am (Not/AZone)', NOW), null, 'an unknown zone is no reset');
});
