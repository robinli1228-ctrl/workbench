// The user's assistant: one role above all projects, in a project of its own that no list shows. It is set up by choosing a
// device, CLI and model, has the whole of every device, and looks up every project's chats, tasks, notes and CLI sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { PlatformAssistant, ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID, isAssistantRun, namesAssistant, withoutAssistant } from '../src/platform-assistant.mjs';
import { pageProjects, workspaceScope, WorkspaceStateFeed } from '../src/workspace-state.mjs';
import { deviceAccessFor, deviceAccessList } from '../src/device-access.mjs';
import { freezeExecutionConfiguration, supportsMinimalInstructions } from '../src/execution-configuration.mjs';
import { PushNotifications } from '../src/push-notifications.mjs';
import { assistantHistoryInput } from '../src/wb-cli.mjs';
import { tr } from '../src/i18n.mjs';
import { assistantChoices, ordinaryProjects, isAssistant } from '../public/assistant.js';
import { settingsView } from '../public/settings-page.js';

const runtime = (type, models = ['big', 'small']) => ({ type, checkedAt: new Date().toISOString(), installed: true, available: true, supported: true, authReady: true, efforts: ['low', 'high'], models: models.map(id => ({ id })) });
const worker = (id, extra = {}) => ({ id, name: `${id}-name`, workspaceRoot: '/work', runtimes: [runtime('claude'), runtime('codex')],
  capabilities: { projectSetup: 1, projectSpace: 1, runtimeDiscovery: true, platformAssistant: 1, minimalInstructions: 1, deviceRead: 4, permissionScopes: { claude: ['device'], codex: ['project', 'device'] } }, ...extra });
const at = minutes => new Date(Date.UTC(2026, 11, 25, 8, minutes)).toISOString();

function env() {
  const db = new Store(':memory:'), prepared = [];
  new NativeTurnsHome({ db });
  for (const id of ['debian', 'mac']) db.put('workers', worker(id));
  db.put('projects', { id: 'p1', name: 'TMS', description: 'Deploy from ai_test only.', supervisorRoleId: 'boss', createdAt: at(0) });
  db.put('projects', { id: 'p2', name: 'Video', createdAt: at(1) });
  db.put('groupConversations', { id: 'c2', projectId: 'p1', title: 'Release', createdAt: at(1) });
  db.put('roles', { id: 'boss', projectId: 'p1', name: 'Manager', systemSupervisor: true, nodeId: 'debian', runtime: 'claude', model: 'big', enabled: true, instructions: 'internal' });
  db.put('roles', { id: 'dev', projectId: 'p1', name: 'dev', nodeId: 'mac', runtime: 'codex', model: 'small', enabled: true, instructions: 'Write the code.' });
  const say = (id, projectId, text, data = {}) => db.put('roomMessages', { id, projectId, conversationId: projectId, sender: 'human', senderName: 'Robin', text, taskIds: [], ...data });
  const sessions = { entries: [], pages: {}, find: id => sessions.entries.find(e => e.sessionId === id) || null, search: async input => ({ asked: input }), read: async (entry, cursor) => sessions.pages[cursor || 'latest'] };
  const online = new Set(['debian', 'mac']);
  const assistant = new PlatformAssistant({ db, online: id => online.has(id), change() {}, sessions, tasks: (projects, input) => ({ projects: projects.map(p => p.name), input }),
    projects: { prepare: async (projectId, nodeId) => { prepared.push(nodeId); return db.bindWorkspace(projectId, nodeId, { localRoot: `/work/${db.get('projects', projectId).folderName}` }); } } });
  return { db, assistant, sessions, online, prepared, say };
}
const choice = (extra = {}) => ({ nodeId: 'debian', runtime: 'claude', model: 'big', effort: 'high', ...extra });

test('choosing a device, CLI and model sets it up; nothing exists before, and it is no ordinary project', async () => {
  const e = env();
  assert.equal(e.assistant.view().configured, false);
  assert.deepEqual(pageProjects(e.db).map(p => p.id), ['p1', 'p2']);
  const view = await e.assistant.configure(choice());
  assert.deepEqual([view.configured, view.nodeId, view.runtime, view.model, view.effort], [true, 'debian', 'claude', 'big', 'high']);
  const role = e.db.get('roles', ASSISTANT_ROLE_ID), project = e.db.get('projects', ASSISTANT_PROJECT_ID);
  assert.deepEqual([role.platformAssistant, role.systemSupervisor, role.permissionScope], [true, true, 'device']);
  assert.deepEqual([project.systemConfig, project.assistant, project.supervisorRoleId], [true, true, ASSISTANT_ROLE_ID]);
  assert.deepEqual(pageProjects(e.db).map(p => p.id), ['p1', 'p2', ASSISTANT_PROJECT_ID], 'the page gets it last');
  assert.equal(workspaceScope(e.db, null).projectId, 'p1', 'a page without a choice opens an ordinary project');
  assert.equal(workspaceScope(e.db, ASSISTANT_PROJECT_ID).projectId, ASSISTANT_PROJECT_ID);
  await e.assistant.configure(choice({ model: 'small', effort: '' }));
  assert.deepEqual(e.prepared, ['debian'], 'the folder is made once per device');
  assert.deepEqual([e.db.get('roles', ASSISTANT_ROLE_ID).model, e.db.get('roles', ASSISTANT_ROLE_ID).effort, e.db.get('roles', ASSISTANT_ROLE_ID).revision], ['small', null, 2]);
});

test('an offline device, an old Worker or an unknown model is refused, and work in progress keeps its device and CLI', async () => {
  const e = env();
  e.online.delete('mac');
  await assert.rejects(e.assistant.configure(choice({ nodeId: 'mac' })));
  e.online.add('mac');
  await assert.rejects(e.assistant.configure(choice({ model: 'gone' })));
  e.db.put('workers', worker('mac', { capabilities: { ...worker('mac').capabilities, platformAssistant: undefined } }));
  await assert.rejects(e.assistant.configure(choice({ nodeId: 'mac' })), new RegExp('mac-name'));
  assert.equal(e.assistant.view().configured, false, 'a refused choice leaves nothing behind');
  assert.equal(e.db.get('projects', ASSISTANT_PROJECT_ID), null);
  await e.assistant.configure(choice());
  new Rooms(e.db).post(ASSISTANT_PROJECT_ID, { clientMessageId: 'm1', text: 'What is new?' });
  await assert.rejects(e.assistant.configure(choice({ runtime: 'codex' })), new RegExp(tr('assistant.busy').slice(0, 10)));
  await e.assistant.configure(choice({ model: 'small' }));
  assert.equal(e.db.chatTasks().find(t => t.projectId === ASSISTANT_PROJECT_ID).model, 'small', 'a new model also applies to the waiting message');
});

test('a message without @ goes to it, with its own duties and rules instead of the project team\'s', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.assistant.saveRules(' Pick the option that saves space. ');
  assert.throws(() => e.assistant.saveRules('x'.repeat(4001)));
  const message = new Rooms(e.db).post(ASSISTANT_PROJECT_ID, { clientMessageId: 'm1', text: 'What is new?' });
  const task = e.db.get('tasks', message.taskIds[0]);
  assert.equal(task.roleId, ASSISTANT_ROLE_ID);
  const run = e.db.put('runs', { id: 'r1', projectId: ASSISTANT_PROJECT_ID, taskId: task.id, roleId: ASSISTANT_ROLE_ID, roleSessionId: 's1', nodeId: 'debian', status: 'queued', roleSnapshot: task.roleSnapshot, minimalInstructions: 1 });
  assert.equal(supportsMinimalInstructions(run, e.db.get('workers', 'debian')), true);
  const frozen = freezeExecutionConfiguration(e.db, 'r1');
  assert.equal(frozen.roleInstructions, tr('assistant.instructions'));
  assert.equal(frozen.platformPrompt, '');assert.equal(frozen.supervisorPrompt, '');
  assert.match(frozen.projectNotes, /saves space/);
  assert.ok(isAssistantRun(run));
  assert.equal(isAssistantRun({ ...run, projectId: 'p1' }), false, 'the flag alone is not enough');
});

test('it has the whole of every device, whatever is stored; other projects keep their levels', async () => {
  const e = env();
  await e.assistant.configure(choice());
  const own = { ...e.db.get('projects', ASSISTANT_PROJECT_ID), deviceAccess: { mac: { read: 'none', write: 'none' } } };
  assert.deepEqual(deviceAccessFor(own, 'mac'), { read: 'all', write: 'all' });
  assert.ok(deviceAccessList(e.db, own, { projectId: ASSISTANT_PROJECT_ID, online: () => true }).every(d => d.run && d.write === 'all'));
  assert.deepEqual(deviceAccessFor(e.db.get('projects', 'p1'), 'mac'), { read: 'all', write: 'project' });
});

test('wb setup catalog: who works, who waits for the user, then one project or device in full', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.say('a', 'p1', 'hello', { createdAt: at(5) });
  e.db.put('runs', { id: 'r1', projectId: 'p1', conversationId: 'c2', roleId: 'dev', nodeId: 'mac', status: 'running', roleSnapshot: { name: 'dev' }, createdAt: at(6) });
  e.db.put('runs', { id: 'r2', projectId: 'p1', roleId: 'boss', nodeId: 'debian', status: 'running', roleSnapshot: { name: 'Manager' }, createdAt: at(7) });
  e.db.put('approvals', { id: 'q1', runId: 'r2', kind: 'question', status: 'pending' });
  e.db.put('conversationTasks', { id: 't1', projectId: 'p1', conversationId: 'c2', number: 1, title: 'Ship', status: 'in_progress' });
  e.db.put('nativeTurns', { id: 'n1', nodeId: 'mac', runtime: 'claude', sessionId: 'sess-0001', status: 'waiting_user', createdAt: at(8) });
  e.sessions.entries.push({ sessionId: 'sess-0001', title: 'Fix the login', nodeId: 'mac', runtime: 'claude' });
  const now = e.assistant.catalog();
  assert.deepEqual(now.projects.map(p => p.name), ['TMS', 'Video'], 'its own project is not among them');
  const [main, release] = now.projects[0].chats;
  assert.ok(Date.now() - Date.parse(main.lastActiveAt) < 60000, 'when Home received the newest message, not where a reply is displayed');
  assert.deepEqual([main.waitingForUser.map(r => r.role), main.working], [['Manager'], undefined]);
  assert.deepEqual([release.working.map(r => r.role), release.openTasks], [['dev'], 1]);
  assert.deepEqual([now.sessions[0].title, now.sessions[0].waitingForUser, now.sessions[0].device], ['Fix the login', true, 'mac-name']);
  assert.equal(now.devices.length, 2);
  const { project } = e.assistant.catalog('TMS');
  assert.equal(project.notes, 'Deploy from ai_test only.');
  assert.deepEqual(project.roles.map(r => [r.name, r.device, r.instructions]), [['Manager', 'debian-name', undefined], ['dev', 'mac-name', 'Write the code.']]);
  assert.equal(e.assistant.catalog('mac-name').device.id, 'mac');
  assert.throws(() => e.assistant.catalog('nope'), /TMS, Video/);
});

test('wb history covers every chat: the latest messages without words, a search with them, one chat when named', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.say('a', 'p1', 'the login page is slow', { createdAt: at(1) });
  e.say('b', 'p2', 'cut the login scene', { createdAt: at(2) });
  e.say('c', 'p1', 'released', { conversationId: 'c2', createdAt: at(3), sender: 'agent', senderName: 'dev', roleId: 'dev' });
  e.say('hidden', 'p1', 'kept internal', { visibility: 'internal', createdAt: at(4) });
  e.say('own', ASSISTANT_PROJECT_ID, 'login?', { conversationId: ASSISTANT_PROJECT_ID, createdAt: at(5) });
  const ids = result => result.items.map(item => item.id);
  const latest = await e.assistant.history({ action: 'search', query: '' });
  assert.deepEqual(ids(latest), ['c', 'b', 'a'], 'internal messages and its own chat are left out');
  assert.deepEqual([latest.items[0].project, latest.items[0].chat, latest.items[2].user], ['TMS', 'Release', true]);
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: 'login' })), ['b', 'a']);
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: 'login', project: 'TMS', chat: 'TMS' })), ['a']);
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: '', chat: 'Release' })), ['c']);
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: '', role: 'dev' })), ['c']);
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: '', role: 'user', since: at(2) })), ['b']);
  const one = await e.assistant.history({ action: 'search', query: '', limit: 1 });
  assert.deepEqual([ids(one), one.more], [['c'], true]);
  await assert.rejects(e.assistant.history({ action: 'search', query: '', role: 'nobody' }));
  await assert.rejects(e.assistant.history({ action: 'search', query: 'login', role: 'nobody' }));
  assert.deepEqual(ids(await e.assistant.history({ action: 'search', query: 'released', role: 'dev' })), ['c'], 'a role only one project has');
  await assert.rejects(e.assistant.history({ action: 'search', query: 'login', project: 'nope' }), /TMS, Video/);
  await assert.rejects(e.assistant.history({ action: 'search', query: '', chat: 'nope' }), /nope/);
  const read = await e.assistant.history({ action: 'read', id: 'c' });
  assert.deepEqual([read.project, read.content], ['TMS', 'released'], 'an ID alone finds its project and chat');
  await assert.rejects(e.assistant.history({ action: 'read', id: 'missing' }), /missing/);
  assert.deepEqual((await e.assistant.history({ action: 'tasks', project: 'TMS' })).projects, ['TMS', 'Video']);
});

test('wb history without words reaches old chats and follows role names as a search does', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.say('old', 'p2', 'the first cut', { createdAt: at(0) });
  e.say('renamed', 'p1', 'before the new name', { createdAt: at(1), sender: 'agent', senderName: 'coder', roleId: 'dev' });
  e.db.transaction(() => { for (let i = 0; i < 450; i++) e.say(`n${i}`, 'p1', 'noise', { createdAt: at(2) }); });
  const ids = async input => (await e.assistant.history({ action: 'search', query: '', ...input })).items.map(item => item.id);
  assert.deepEqual(await ids({ project: 'Video' }), ['old']);
  assert.deepEqual(await ids({ until: at(0) }), ['old']);
  for (const role of ['dev', 'DEV']) assert.deepEqual(await ids({ role }), ['renamed'], 'said under a former name');
  assert.deepEqual(await ids({ role: 'Supervisor' }), [], 'the manager goes by its default names too');
  const plan = e.db.db.prepare("EXPLAIN QUERY PLAN SELECT m.seq FROM room_message_receipts m CROSS JOIN records r ON r.kind='roomMessages' AND r.id=m.message_id WHERE m.seq<? ORDER BY m.seq DESC LIMIT ?").all(9, 9).map(row => row.detail).join();
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('settings are applied one at a time, also while a CLI is still being checked', async () => {
  const e = env();
  const stale = worker('debian'); for (const r of stale.runtimes) r.checkedAt = '2026-01-01T00:00:00.000Z'; e.db.put('workers', stale);
  let checked; e.assistant.refreshRuntimes = () => new Promise(resolve => { checked = () => { e.db.put('workers', worker('debian')); resolve(); }; });
  const first = e.assistant.configure(choice());
  await assert.rejects(e.assistant.configure(choice({ nodeId: 'mac' })), new RegExp(tr('assistant.preparing').slice(0, 10)));
  checked(); assert.equal((await first).nodeId, 'debian');
  assert.equal((await e.assistant.configure(choice({ nodeId: 'mac' }))).nodeId, 'mac');
});

test('a device that cannot make its folder leaves nothing the page would open', async () => {
  const e = env();
  e.assistant.projects.prepare = async () => { throw new Error('disk full'); };
  await assert.rejects(e.assistant.configure(choice()), /disk full/);
  assert.deepEqual([e.assistant.view().configured, pageProjects(e.db).map(p => p.id)], [false, ['p1', 'p2']]);
});

test('with no ordinary project left the page opens none, not the assistant', async () => {
  const e = env();
  await e.assistant.configure(choice());
  for (const id of ['p1', 'p2']) e.db.remove('projects', id);
  assert.equal(workspaceScope(e.db, 'p1').projectId, null);
  assert.equal(new WorkspaceStateFeed().read({ projects: pageProjects(e.db), runs: [], tasks: [] }, 'p1').projectId, null);
});

test('rules saved from the page keep lines that were added since it read them', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.assistant.saveRules('Save space.\nAsk before spending.');
  const base = e.assistant.view().rules;
  e.db.put('projects', { ...e.db.get('projects', ASSISTANT_PROJECT_ID), description: `${base}\nAnswer in Chinese.` });
  assert.equal(e.assistant.saveRules('Save space.', base).rules, 'Save space.\nAnswer in Chinese.', 'the removed line stays removed');
  assert.equal(e.assistant.saveRules('Only this.').rules, 'Only this.');
});

test('a share-link guest neither reaches the assistant by any of its IDs nor sees it in a list', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.db.put('runs', { id: 'r1', projectId: ASSISTANT_PROJECT_ID, status: 'waiting_user' });
  e.db.put('runs', { id: 'r2', projectId: 'p1', status: 'waiting_user' });
  for (const id of ['r1', 'r2']) e.db.put('approvals', { id: `${id}:q1`, runId: id, status: 'pending' });
  e.db.put('roleSessions', { id: 's1', projectId: ASSISTANT_PROJECT_ID, nativeSessionId: 'sess-assistant' });
  e.db.put('nativeTurns', { id: 'turn1', nodeId: 'mac', runtime: 'claude', sessionId: 'sess-assistant', status: 'waiting_user' });
  for (const sent of [['r1:q1'], ['mac', 'turn1'], { runtime: 'claude', sessionId: 'sess-assistant', prompt: 'hi' }, { projectId: ASSISTANT_PROJECT_ID }, { a: [{ b: 'r1' }] }, ['x,sess-assistant']]) assert.equal(namesAssistant(e.db, sent), true, JSON.stringify(sent));
  for (const sent of [['r2:q1'], ['p1'], { text: 'what does r1 do' }, {}, null]) assert.equal(namesAssistant(e.db, sent), false, JSON.stringify(sent));
  const seen = withoutAssistant(e.db, { assistant: e.assistant.view(), projects: pageProjects(e.db), runs: e.db.list('runs'), approvals: e.db.list('approvals'), nativeTurnExecutions: e.db.list('nativeTurns'),
    sessionQueues: { [ASSISTANT_PROJECT_ID]: {}, p1: {} }, items: [{ id: 'sess-assistant' }, { id: 'sess-other' }] });
  assert.deepEqual([seen.assistant, seen.projects.map(p => p.id), seen.runs.map(r => r.id), seen.approvals.map(a => a.id), seen.nativeTurnExecutions, Object.keys(seen.sessionQueues), seen.items], [undefined, ['p1', 'p2'], ['r2'], ['r2:q1'], [], ['p1'], [{ id: 'sess-other' }]]);
});

test('a session reads newest first, tool calls by name, and the cursor goes on to what came before', async () => {
  const e = env(), long = 'x'.repeat(3900);
  e.sessions.entries.push({ sessionId: 'sess-0001', title: 'Fix the login', nodeId: 'mac', runtime: 'claude', workspace: '/w' });
  const row = (n, role, text, extra = {}) => ({ id: `sess-0001:${n}`, role, text, timestamp: at(n), ...extra });
  e.sessions.pages.latest = { nextCursor: 'older', messages: [row(10, 'user', `first ${long}`), row(11, 'assistant', `second ${long}`), row(12, 'user', `third ${long}`), row(13, 'assistant', `fourth ${long}`),
    row(14, 'tool_call', undefined, { name: 'Bash' }), row(15, 'tool_result', undefined, { output: 'SECRET OUTPUT' }), row(16, 'tool_call', undefined, { name: 'Bash' }), row(17, 'tool_call', undefined, { name: 'Edit' }), row(18, 'assistant', 'done')] };
  e.sessions.pages.older = { nextCursor: null, messages: [row(1, 'user', 'the very first')] };
  const page = await e.assistant.history({ action: 'read', id: 'sess-0001' });
  assert.deepEqual([page.session, page.device, page.folder], ['Fix the login', 'mac-name', '/w']);
  assert.deepEqual(page.messages.slice(-2).map(m => [m.from, m.text]), [['tools', 'Bash ×2, Edit'], ['assistant', 'done']]);
  assert.doesNotMatch(JSON.stringify(page), /SECRET/);
  assert.equal(page.messages.at(-3).text.startsWith('fourth'), true);
  // The session grew meanwhile: the first page moved on, what was shown lies one page back.
  const moved = e.sessions.pages.latest;
  e.sessions.pages.latest = { nextCursor: 'middle', messages: [row(20, 'user', 'new')] };e.sessions.pages.middle = moved;
  const seen = [...page.messages.map(m => m.text)];let cursor = page.nextCursor;
  while (cursor) { const next = await e.assistant.history({ action: 'read', id: 'sess-0001', cursor }); seen.unshift(...next.messages.map(m => m.text)); cursor = next.nextCursor; }
  assert.deepEqual(seen.map(text => text.split(' ')[0]), ['the', 'first', 'second', 'third', 'fourth', 'Bash', 'done'], 'nothing twice, nothing missed');
  await assert.rejects(e.assistant.history({ action: 'read', id: 'sess-0001', cursor: 'broken' }));
  e.sessions.pages.latest = { messages: [], previewAvailable: false, notice: 'The transcript is too large' };
  assert.equal((await e.assistant.history({ action: 'read', id: 'sess-0001' })).note, 'The transcript is too large', 'unreadable is not empty');
});

test('its replies and questions notify the phone like any chat; other system projects stay silent', async () => {
  const e = env();
  await e.assistant.configure(choice());
  e.db.put('projects', { id: 'sys', name: 'Old', systemConfig: true });
  const push = new PushNotifications({ db: e.db, fetch: async () => ({ ok: true }), now: () => new Date(at(30)), schedule: () => null, log: { error() {} } });
  push.configure({ code: `wbpush:${Buffer.from(JSON.stringify({ url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: `tk_${'a'.repeat(29)}`, read: `tk_${'b'.repeat(29)}` })).toString('base64url')}` });
  push.scan();
  for (const [id, projectId] of [['r1', ASSISTANT_PROJECT_ID], ['r2', 'sys']]) {
    e.db.put('runs', { id, projectId, roleId: 'x', status: 'succeeded', result: 'done', createdAt: at(10) });
    e.say(`result-${id}`, projectId, 'done', { sender: 'agent', runId: id, createdAt: at(11) });
  }
  assert.equal(push.scan(), 1);
});

test('the wb history words of the assistant', () => {
  assert.deepEqual(assistantHistoryInput([]), { action: 'search', query: '' });
  assert.deepEqual(assistantHistoryInput(['login', 'slow', '--project', 'TMS', '--chat', 'Release', '--limit', '5']), { action: 'search', project: 'TMS', chat: 'Release', query: 'login slow', limit: 5 });
  assert.deepEqual(assistantHistoryInput(['search', '--', '--project']), { action: 'search', query: '--project' }, 'words after -- are words');
  assert.deepEqual(assistantHistoryInput(['--tasks', '--status', 'all']), { action: 'tasks', status: 'all' });
  assert.deepEqual(assistantHistoryInput(['--sessions', 'login', '--device', 'mac', '--limit', '3']), { action: 'sessions', query: 'login', device: 'mac', limit: 3 });
  assert.deepEqual(assistantHistoryInput(['read', 'm1', '--project', 'TMS']), { action: 'read', id: 'm1' });
  assert.deepEqual(assistantHistoryInput(['read', 'm1', '4000', 'v1']), { action: 'read', id: 'm1', offset: 4000, version: 'v1' });
  assert.deepEqual(assistantHistoryInput(['read', 'r1', '--at', '7']), { action: 'read', id: 'r1', at: 7 });
  assert.deepEqual(assistantHistoryInput(['read', 's1', '--cursor', 'abc']), { action: 'read', id: 's1', cursor: 'abc' });
  for (const bad of [['read'], ['read', 'a', 'b'], ['--sessions', '--limit', 'x'], ['--tasks', 'word'], ['--sessions', '--nope']]) assert.throws(() => assistantHistoryInput(bad), undefined, bad.join(' '));
});

test('the settings tab offers the online devices whose Worker knows it, their signed-in CLIs, and keeps a saved choice', () => {
  const off = { ...worker('off'), online: false }, old = { ...worker('old', { capabilities: {} }), online: true }, on = { ...worker('on'), online: true };
  on.runtimes[1].authReady = false; on.runtimes[0].models = [{ id: 'big', efforts: ['max'] }, { id: 'small' }];
  const none = { nodeId: null, runtime: null, model: null, effort: null };
  const first = assistantChoices([off, old, on], none);
  assert.deepEqual(first.devices.map(d => [d.id, d.disabled]), [['old', true], ['on', false]]);
  assert.deepEqual([first.groups, first.choice, first.efforts], [[], '', []]);
  const picked = assistantChoices([off, old, on], none, { nodeId: 'on', choice: 'claude|big' });
  assert.deepEqual([picked.groups.map(g => g.runtime), picked.choice, picked.efforts], [['claude'], 'claude|big', ['max']]);
  assert.deepEqual(assistantChoices([on], none, { nodeId: 'on', choice: 'claude|small' }).efforts, ['low', 'high']);
  // Its device went offline and reports no model: the choice in force stays, on another device it has to be made anew.
  off.runtimes = [];
  const saved = { nodeId: 'off', runtime: 'claude', model: 'gone', effort: 'high' };
  const kept = assistantChoices([off, on], saved);
  assert.deepEqual([kept.devices.map(d => d.id), kept.choice, kept.efforts], [['off', 'on'], 'claude|gone', ['high']]);
  assert.equal(assistantChoices([off, on], saved, { nodeId: 'on', choice: 'claude|gone' }).choice, '');
  const removed = assistantChoices([on], saved);
  assert.deepEqual([removed.devices.map(d => [d.id, d.note]), removed.choice], [[['off', 'Removed device'], ['on', '']], 'claude|gone'], 'a removed device is not silently replaced by another');
  assert.deepEqual([settingsView('assistant').tab, settingsView('assistant').scope], ['assistant', 'global']);
  const projects = [{ id: 'p' }, { id: 'a', systemConfig: true, assistant: true }];
  assert.deepEqual([ordinaryProjects(projects).map(p => p.id), projects.map(isAssistant)], [['p'], [false, true]]);
});
