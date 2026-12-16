// A role that @-mentions another role in wb call (or in wb note from an older wb) notifies it, without ever costing the
// note or call it rides on. A current wb note names the roles it notifies with --role instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { RoleCalls } from '../src/role-calls.mjs';
import { callWithMentions, noteWithMentions, mentionedRoles } from '../src/agent-calls.mjs';
import { noteArgs } from '../src/wb-tools.mjs';
import { tr } from '../src/i18n.mjs';

const P = 'p1';
function env() {
  const db = new Store(':memory:');
  db.put('projects', { id: P, name: 'demo', supervisorRoleId: 'sup' });
  db.put('workspaces', { id: `${P}:w1`, projectId: P, nodeId: 'w1', localRoot: '/xxxxx' });
  for (const [id, name, extra] of [['sup', 'Supervisor', { systemSupervisor: true }], ['b', 'Builder', {}], ['c', 'Checker', {}], ['r', 'Reviewer', {}], ['off', 'Offline', { enabled: false }], ['old', 'Retired', { archivedAt: '2026-11-01T00:00:00Z' }]])
    db.put('roles', { id, projectId: P, name, nodeId: 'w1', runtime: 'claude', model: 'm', mode: 'workspace-write', enabled: true, ...extra });
  db.put('roomMessages', { id: 'm1', projectId: P, sender: 'human', text: 'work', taskIds: ['t1'] });
  db.put('tasks', { id: 't1', projectId: P, origin: 'chat', roleId: 'b', roleSnapshot: db.get('roles', 'b'), prompt: 'work', sourceMessageId: 'm1', status: 'in_progress', currentRunId: 'r1' });
  db.put('runs', { id: 'r1', projectId: P, taskId: 't1', roleId: 'b', roleSnapshot: db.get('roles', 'b'), nodeId: 'w1', sourceMessageId: 'm1', status: 'running', lastSeq: 0 });
  const calls = new RoleCalls(db), rooms = new Rooms(db); rooms.touch = () => {};
  calls.adoptTask('t1');
  db.put('runs', { ...db.get('runs', 'r1'), requestId: 'task:t1' });
  const run = () => db.get('runs', 'r1'), ctx = { db, calls, rooms };
  const call = input => callWithMentions(ctx, run(), { requestId: `r1:c-${Math.random().toString(36).slice(2)}`, ...input });
  const note = text => noteWithMentions(ctx, run(), text);
  const targetsOf = ids => ids.map(id => db.get('coordinationRequests', id).targetRoleId).sort();
  return { db, run, call, note, targetsOf };
}

test('mentions resolve to roles that would not have it otherwise', () => {
  const { db, run } = env();
  const names = text => mentionedRoles(db, run(), text).map(r => r.id).sort();
  assert.deepEqual(names('T41 @Checker：请裁决这个取舍'), ['c']);
  assert.deepEqual(names('@Checker请看一下'), ['c'], 'a name running straight into the next word');
  assert.deepEqual(names('@Builder 自己 @Retired 和 @someone，邮件 a@Checker'), [], 'self, archived, unknown names and addresses do not count');
  assert.deepEqual(names('@Reviewer and @Checker, also @Reviewer again'), ['c', 'r']);
  assert.deepEqual(names('@Supervisor take a look'), ['sup']);
});

test('a note that mentions roles reaches them as a consultation; one that cannot is posted as before', () => {
  const { db, note, targetsOf } = env();
  const sent = note('T41 @Checker 方案事实冲突需裁决');
  assert.deepEqual(targetsOf(sent.requestIds), ['c']);
  assert.equal(db.get('coordinationRequests', sent.requestId).kind, 'consult');
  assert.match(sent.hint, /@Checker/, 'the writer is told the note became a consultation');
  assert.equal(note('T41 @Checker 方案事实冲突需裁决').requestId, sent.requestId, 'a retried note notifies once');
  const plain = note('@Offline 离线，先跳过');
  assert.equal(plain.sender, 'agent');assert.equal(plain.requestId, undefined, 'a role that cannot take it: a plain note, no error');
  assert.equal(note('进度：已完成第一步').sender, 'agent');
});

test('a mention never costs the call: the call goes out as asked, the mentioned roles get a copy or the sender is told why', () => {
  const { db, call, targetsOf } = env();
  const both = call({ role: 'Checker', kind: 'direct', text: 'fix it, then @Reviewer checks the totals' });
  assert.deepEqual(targetsOf(both.requestIds), ['c'], 'the call itself keeps its own id, so wb wait with it still works');
  assert.ok(both.requestId.startsWith('r1:c-'));
  assert.deepEqual(targetsOf(both.mentionRequestIds), ['r']);assert.match(both.hint, /@Reviewer/);
  const failed = call({ role: 'Checker', kind: 'consult', text: 'is this right? @Offline too' });
  assert.deepEqual(targetsOf(failed.requestIds), ['c']);assert.match(failed.hint, /@Offline/);assert.equal(failed.mentionRequestIds, undefined);
  assert.deepEqual(targetsOf(call({ role: 'Checker', kind: 'transfer', text: 'yours now; ask @Reviewer if stuck' }).requestIds), ['c'], 'a transfer keeps its one recipient');
});

test('mentions do not wake the caller, a role sent the same call, or a role already working on this turn\'s call', () => {
  const { db, run, call, note } = env();
  call({ role: 'Checker', kind: 'direct', text: 'please fix' });
  assert.equal(note('已交给 @Checker 处理').requestId, undefined, 'Checker already has an open call from this turn');
  db.put('coordinationRequests', { id: 'from-checker', projectId: P, conversationId: P, kind: 'consult', targetRoleId: 'c', status: 'running' });
  db.put('coordinationRequests', { id: 'asked', projectId: P, conversationId: P, kind: 'consult', targetRoleId: 'b', parentRequestId: 'from-checker', callMessageId: 'call:shared', status: 'running', currentRunId: 'r1' });
  db.put('coordinationRequests', { id: 'asked-too', projectId: P, conversationId: P, kind: 'consult', targetRoleId: 'r', parentRequestId: 'from-checker', callMessageId: 'call:shared', status: 'running' });
  const asked = { ...run(), id: 'r9', requestId: 'asked' };
  assert.deepEqual(mentionedRoles(db, asked, '@Checker @Reviewer 答案是 7').map(r => r.id), []);
  assert.deepEqual(mentionedRoles(db, asked, '@Supervisor 请看').map(r => r.id), ['sup']);
});

// ---- wb note --role: the roles to notify are a field of their own; @ or a name in the text notifies no one.
test('a note names the roles it notifies with --role; @ in the text no longer notifies, and the answer says so', () => {
  const { db, run, targetsOf } = env(), ctx = { db, calls: new RoleCalls(db), rooms: Object.assign(new Rooms(db), { touch: () => {} }) };
  const note = (text, roles) => noteWithMentions(ctx, run(), text, roles);
  const sent = note('T54 归我，这些文件先别动', ['Checker', '@Reviewer']);
  assert.deepEqual(targetsOf(sent.requestIds), ['c', 'r']); assert.deepEqual(sent.notified.sort(), ['Checker', 'Reviewer']);
  assert.equal(db.get('coordinationRequests', sent.requestId).kind, 'consult');
  assert.equal(sent.hint, tr('agentCalls.noteSentToRoles', { names: sent.notified.map(name => `@${name}`).join(' ') }));
  assert.equal(note('T54 归我，这些文件先别动', ['@Reviewer', 'Checker']).requestId, sent.requestId, 'a retried note notifies once, whatever the order of --role');
  assert.equal(note('T54 归我，这些文件先别动', ['c', 'Reviewer', 'Checker']).requestId, sent.requestId, 'or however it spells the same roles');
  // The case that started it: the text addresses a role by name only. Posted, nobody notified, and the writer is told.
  const named = note('Checker：T54 归我，这些文件先别动', []);
  assert.equal(named.sender, 'agent'); assert.equal(named.requestId, undefined); assert.deepEqual(named.notified, []);
  assert.equal(named.hint, tr('agentCalls.noteNobodyNotified'));
  const at = note('进度同步给 @Supervisor', []);
  assert.equal(at.requestId, undefined); assert.equal(at.hint, tr('agentCalls.noteMentionNotNotified', { names: '@Supervisor' }));
  assert.equal(db.listProject('coordinationRequests', P).filter(r => r.targetRoleId === 'sup').length, 0, '@ in the text reached no one');
});

test('a note with --role that cannot reach its roles fails and posts nothing', () => {
  const { db, run } = env(), ctx = { db, calls: new RoleCalls(db), rooms: Object.assign(new Rooms(db), { touch: () => {} }) };
  const before = db.listProject('roomMessages', P).length, callsBefore = db.listProject('coordinationRequests', P).length;
  assert.throws(() => noteWithMentions(ctx, run(), 'hi', ['Nobody']), new RegExp(tr('home.targetRoleNotFoundUse').slice(0, 8)));
  assert.throws(() => noteWithMentions(ctx, run(), 'hi', ['Builder']), new RegExp(tr('agentCalls.noteSelf').slice(0, 8)));
  assert.throws(() => noteWithMentions(ctx, run(), 'hi', ['b']), new RegExp(tr('agentCalls.noteSelf').slice(0, 8)), 'its own role ID');
  const supervisor = { ...run(), roleId: 'sup', roleSnapshot: db.get('roles', 'sup') };
  assert.throws(() => noteWithMentions(ctx, supervisor, 'hi', ['supervisor']), new RegExp(tr('agentCalls.noteSelf').slice(0, 8)), 'a supervisor alias');
  // One role could take it and the next cannot: the first notification is taken back with the rest.
  assert.throws(() => noteWithMentions(ctx, run(), 'hi', ['Checker', 'Offline']));
  assert.throws(() => noteWithMentions(ctx, run(), 'hi', ['Checker', 'Retired']));
  assert.equal(db.listProject('coordinationRequests', P).length, callsBefore, 'no call was left behind');
  assert.throws(() => noteWithMentions(ctx, { ...run(), requestId: null }, 'hi', ['Checker']), new RegExp(tr('agentCalls.noteRolesUnavailable').slice(0, 8)));
  assert.throws(() => noteWithMentions(ctx, { ...run(), collaborationBatchId: 'batch-1' }, 'hi', ['Checker']), new RegExp(tr('agentCalls.noteRolesUnavailable').slice(0, 8)));
  assert.equal(db.listProject('roomMessages', P).length, before, 'nothing was posted');
});

test('wb note reads --role apart from the text', () => {
  assert.deepEqual(noteArgs(['--role', 'GPT', 'T54', '归我']), { roles: ['GPT'], text: 'T54 归我' });
  assert.deepEqual(noteArgs(['进度', '--role', 'GPT', '--role', 'Opus', '已完成']), { roles: ['GPT', 'Opus'], text: '进度 已完成' });
  assert.deepEqual(noteArgs(['GPT：T54 归我']), { roles: [], text: 'GPT：T54 归我' });
  assert.throws(() => noteArgs(['hi', '--role']), new RegExp(tr('wbTools.noteRoleMissing').slice(0, 8)));
  assert.throws(() => noteArgs(['--role=', 'hi']), new RegExp(tr('wbTools.noteRoleMissing').slice(0, 8)));
  // Forms carried over from wb call do not end up in the posted line.
  assert.deepEqual(noteArgs(['--role=GPT', '--text', 'T54 归我']), { roles: ['GPT'], text: 'T54 归我' });
  assert.deepEqual(noteArgs(['--text=T54 归我', '--role', 'GPT']), { roles: ['GPT'], text: 'T54 归我' });
});
