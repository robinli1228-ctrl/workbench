// What the assistant does for the user in other chats and sessions, and the settings it changes. The page's requests are
// answered here by the code Home runs for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { Rooms } from '../src/rooms.mjs';
import { RoleCalls } from '../src/role-calls.mjs';
import { NativeTurnsHome } from '../src/native-turns.mjs';
import { GroupConversations } from '../src/group-conversations.mjs';
import { ProactiveFollowup } from '../src/proactive-followup.mjs';
import { AssistantActions } from '../src/assistant-actions.mjs';
import { assistantCallInput, setupChange } from '../src/wb-cli.mjs';
import { turnOrigin } from '../src/run-context.mjs';
import { ScheduledJobs } from '../src/scheduled-jobs.mjs';
import { setLanguage } from '../src/i18n.mjs';

function env() {
  const db = new Store(':memory:'), rooms = new Rooms(db), calls = new RoleCalls(db), followup = new ProactiveFollowup(db, rooms), requests = [], sent = [], turns = new NativeTurnsHome({ db, change: () => {} });
  const runtime = type => ({ type, checkedAt: new Date().toISOString(), installed: true, available: true, supported: true, authReady: true, models: [{ id: 'big', efforts: ['low', 'high'], fast: {} }, { id: 'small', efforts: ['low'] }] });
  for (const [id, name] of [['n1', 'Server'], ['n2', 'Macbook']]) db.put('workers', { id, name, workspaceRoot: '/work', runtimes: [runtime('claude'), runtime('codex')], capabilities: { projectSetup: 1, runtimeDiscovery: true, ...(id === 'n2' ? { localFolderSelection: 1 } : {}), fastReplies: 1, permissionScopes: { claude: ['device'], codex: id === 'n1' ? ['project', 'device'] : ['device'] } } });
  for (const [id, name] of [['p1', 'TMS'], ['p2', 'TMS Reports'], ['sys', 'hidden']]) {
    db.put('projects', { id, name, description: `about ${name}`, supervisorRoleId: `boss-${id}`, folderName: id, createdAt: new Date().toISOString(), ...(id === 'sys' ? { systemConfig: true } : {}) });
    db.put('roles', { id: `boss-${id}`, projectId: id, name: 'Manager', systemSupervisor: true, nodeId: 'n1', runtime: 'claude', model: 'big', enabled: true, configured: true });
    for (const node of ['n1', 'n2']) db.bindWorkspace(id, node, { localRoot: `/work/${id}` });
  }
  const dev = rooms.saveRole('p1', { name: 'dev', nodeId: 'n1', runtime: 'claude', model: 'big', effort: 'high', enabled: true, instructions: 'write code', permissionScope: 'device' });
  let rules = '- merge only after asking', told = { minutes: 10 }, broken = false, page = true;
  const shown = [];
  const routes = [
    ['POST', /^\/api\/projects\/([^/]+)$/, ([id], b) => db.updateProject(id, b)],
    ['POST', /^\/api\/projects\/([^/]+)\/device-access$/, ([id], b) => db.put('projects', { ...db.get('projects', id), deviceAccess: b.deviceAccess })],
    ['POST', /^\/api\/projects\/([^/]+)\/roles$/, ([id], b) => rooms.saveRole(id, b)],
    ['PATCH', /^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/definition$/, ([id, role], b) => rooms.updateRoleDefinition(id, role, b)],
    ['POST', /^\/api\/projects\/([^/]+)\/roles\/([^/]+)\/archive$/, ([id, role]) => rooms.archiveRole(id, role)],
    ['PUT', /^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/roles\/([^/]+)\/model$/, ([id, chat, role], b) => rooms.setConversationRoleModel(id, chat, role, b)],
    ['GET', /^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/settings$/, ([id, chat]) => new GroupConversations(db).settings(id, chat)],
    ['PUT', /^\/api\/projects\/([^/]+)\/conversations\/([^/]+)\/settings$/, ([id, chat], b) => new GroupConversations(db).updateSettings(id, chat, b)],
    ['GET', /^\/api\/projects\/([^/]+)\/proactive-followup\?conversationId=(.+)$/, ([id, chat]) => followup.view(id, chat)],
    ['POST', /^\/api\/projects\/([^/]+)\/proactive-followup$/, ([id], b) => followup.save(id, b)],
    ['POST', /^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/steer$/, () => { throw new Error('the device is away'); }],
    ['POST', /^\/api\/native-sessions\/([^/]+)\/settings$/, ([node], b) => turns.saveSettings(node, db.get('workers', node), b)],
    ['POST', /^\/api\/native-sessions\/([^/]+)\/turns\/([^/]+)\/(stop|withdraw)$/, ([, id, action]) => db.put('nativeTurns', { ...db.get('nativeTurns', id), ...(action === 'stop' ? { status: 'stopping' } : { status: 'cancelled', withdrawn: true }) })],
    ['POST', /^\/api\/projects\/([^/]+)\/conversations$/, ([id], b) => new GroupConversations(db).create(id, b)],
    ['POST', /^\/api\/projects$/, (_, b) => { db.put('projects', { id: b.requestId, name: b.name, description: b.description, folderName: b.folderName, supervisorRoleId: `boss-${b.requestId}` }); db.put('roles', { id: `boss-${b.requestId}`, projectId: b.requestId, name: 'Manager', systemSupervisor: true, enabled: true, configured: true, ...b.supervisor }); return db.bindWorkspace(b.requestId, b.supervisor.nodeId, { localRoot: b.localRoot || `/work/${b.requestId}` }); }],
    ['POST', /^\/api\/native-sessions\/([^/]+)\/default-folder$/, (_, b) => ({ path: b.projectId ? `/work/${b.projectId}/native-sessions/${b.name}` : '/work/native-sessions' })],
    ['POST', /^\/api\/native-sessions\/([^/]+)\/terminal$/, ([node], b) => {
      if (b.action === 'start') { if (broken) throw new Error('The CLI did not start'); return db.put('terminalSessions', { ...db.get('terminalSessions', b.operationId), status: 'active' }); }
      if (b.action === 'release') { const claim = db.put('terminalSessions', { ...db.get('terminalSessions', b.operationId), status: 'released' }); return db.put('nativeCatalogEntries', { ...db.get('nativeCatalogEntries', claim.catalogEntryId), status: 'draft' }); }
      db.put('nativeCatalogEntries', { id: b.entryId, nodeId: node, runtime: b.runtime, title: b.title, workspace: b.workspace, sessionId: b.runtime === 'claude' ? 'new-session' : null, status: 'prepared' });
      return db.put('terminalSessions', { id: b.operationId, kind: 'native', catalogEntryId: b.entryId, nodeId: node, status: 'prepared' });
    }],
    ['POST', /^\/api\/projects\/([^/]+)\/scheduled-jobs$/, ([id], b) => new ScheduledJobs(db, rooms).save(id, b)],
    ['POST', /^\/api\/projects\/([^/]+)\/scheduled-jobs\/([^/]+)\/toggle$/, ([id, job], b) => new ScheduledJobs(db, rooms).pause(id, job, b.enabled, b.revision)],
    ['POST', /^\/api\/tasks\/([^/]+)\/cancel$/, ([id]) => rooms.cancel(id)],
    ['POST', /^\/api\/runs\/([^/]+)\/stop$/, ([id], b) => calls.stopRun(id, b.commandId).run],
  ];
  const api = async (method, path, body) => {
    requests.push([method, path, body]);
    for (const [verb, pattern, run] of routes) { const m = verb === method && path.match(pattern); if (m) return structuredClone(run(m.slice(1).map(decodeURIComponent), body) ?? null); }
    throw new Error(`no route ${method} ${path}`);
  };
  const actions = new AssistantActions({ db, api, startWait: 1500, show: async place => { if (page) shown.push(place); return page; },
    // The greeting of a CLI started for a new session has ended.
    settle: async () => { for (const s of db.list('terminalSessions')) if (s.status === 'active' && !s.slow) { db.put('terminalSessions', { ...s, status: 'released' }); db.put('nativeCatalogEntries', { ...db.get('nativeCatalogEntries', s.catalogEntryId), sessionId: 'new-session', status: 'ready' }); } },
    findSession: id => db.list('nativeCatalogEntries').find(e => e.id === id || e.sessionId === id) || (id === 'session-0001' ? { id: 'e1', nodeId: 'n1', runtime: 'claude', sessionId: 'session-0001', title: 'Fix the login' } : null), sessionModel: async () => 'big',
    post: (projectId, input) => rooms.post(projectId, input), postSession: async (entry, input) => { sent.push([entry.sessionId, input.text, input.relay]); return { id: 't1', status: 'waiting' }; },
    reports: { tell: () => told, saveTell: value => (told = { ...told, ...value }) }, assistant: { view: () => ({ rules }), saveRules: text => { rules = text; } } });
  return { db, rooms, actions, requests, sent, dev, turns, shown, run: { id: 'r1' }, rules: () => rules, breakStart: value => { broken = value; }, closePage: () => { page = false; } };
}

test('words go to a chat in the user\'s name, once, to whom the chat\'s own rules or the user name', async () => {
  const e = env();
  const first = await e.actions.call(e.run, { project: 'tms', text: 'ship it on Monday' });
  assert.deepEqual([first.to, first.roles], ['TMS', ['Manager']]);
  assert.equal((await e.actions.call(e.run, { project: 'TMS', text: 'ship it on Monday' })).id, first.id, 'a repeated call of the turn sends nothing twice');
  const second = await e.actions.call(e.run, { project: 'p1', role: 'DEV', text: 'I would keep the old index', own: true });
  assert.deepEqual(second.roles, ['dev']);
  const [asked, own] = [first, second].map(({ id }) => e.db.get('roomMessages', id));
  assert.deepEqual([asked.sender, asked.relay, own.relay], ['human', 'user', 'assistant']);
  // The role reads the user's words as theirs, and the assistant's own as those of a colleague.
  assert.equal(turnOrigin(e.db, e.db.get('tasks', asked.taskIds[0])).kind, 'human');
  assert.equal(turnOrigin(e.db, e.db.get('tasks', own.taskIds[0])).kind, 'role');
  await e.actions.call(e.run, { session: 'session-0001', text: 'go on' }); await e.actions.call(e.run, { session: 'session-0001', text: 'try B', own: true });
  assert.deepEqual([e.sent[0], e.sent[1][2]], [['session-0001', 'go on', 'user'], 'assistant']); assert.match(e.sent[1][1], /^\[.+\]\ntry B$/);
  await assert.rejects(e.actions.call(e.run, { project: 'nope', text: 'x' }), /TMS, TMS Reports/); await assert.rejects(e.actions.call(e.run, { project: 'hidden', text: 'x' }));
  await assert.rejects(e.actions.call(e.run, { project: 'TMS', role: 'tester', text: 'x' }), /Manager, dev|dev, Manager/); await assert.rejects(e.actions.call(e.run, { session: 's2', text: 'x' }), /s2/);
  e.db.put('groupConversations', { id: 'c2', projectId: 'p1', title: 'Invoices', createdAt: new Date().toISOString() });
  await assert.rejects(e.actions.call(e.run, { project: 'TMS', text: 'x' }), /TMS, Invoices/, 'two chats: it has to say which');
  assert.equal(e.db.get('roomMessages', (await e.actions.call(e.run, { project: 'TMS', chat: 'invo', text: 'x' })).id).conversationId, 'c2');
});

test('taking a message back works until a role starts on it; stopping ends what runs and what is queued', async () => {
  const e = env(), message = async text => e.db.get('roomMessages', (await e.actions.call(e.run, { project: 'TMS', role: 'dev', text })).id);
  const wrong = await message('wrong chat'); assert.equal((await e.actions.call(e.run, { withdraw: wrong.id })).withdrawn, true);
  assert.equal(e.db.get('tasks', wrong.taskIds[0]).status, 'cancelled');
  const theirs = e.rooms.post('p1', { clientMessageId: 'mine', text: 'typed on the page' }); await assert.rejects(e.actions.call(e.run, { withdraw: theirs.id }), /mine/);
  e.rooms.cancel(theirs.taskIds[0]);
  const running = await message('long work'), task = e.db.get('tasks', running.taskIds[0]);
  e.db.put('runs', { id: 'run1', taskId: task.id, projectId: 'p1', conversationId: 'p1', roleId: e.dev.id, roleSnapshot: { name: 'dev' }, nodeId: 'n1', status: 'running', createdAt: new Date(Date.now() - 600000).toISOString() });
  e.db.put('tasks', { ...task, status: 'in_progress', currentRunId: 'run1' }); await assert.rejects(e.actions.call(e.run, { withdraw: running.id }));
  const queued = await message('then this');
  const { stopped } = await e.actions.call(e.run, { project: 'TMS', stop: true });
  assert.deepEqual(stopped.map(s => [s.role, s.was, s.minutes]), [['dev', 'queued', undefined], ['dev', 'running', 10]]);
  assert.equal(e.db.get('tasks', queued.taskIds[0]).status, 'cancelled'); assert.equal(e.db.get('runs', 'run1').stopRequested, true);
  assert.deepEqual((await e.actions.call(e.run, { project: 'TMS Reports', stop: true })).stopped, []);
});

test('a role, its access and a project change by name; the answer holds the old value', async () => {
  const e = env();
  assert.deepEqual((await e.actions.set({ project: 'TMS', role: 'dev', model: 'small' })).changed, { model: { from: 'big', to: 'small' }, effort: { from: 'high', to: null } }, 'an effort the new model lacks goes back to its default');
  assert.deepEqual((await e.actions.set({ project: 'TMS', role: 'dev', enabled: false, instructions: 'review only' })).changed, { enabled: { from: true, to: false }, instructions: { from: 'write code', to: 'review only' } });
  assert.equal(e.db.get('roles', e.dev.id).permissionScope, 'device', 'what was not named stays');
  assert.deepEqual((await e.actions.set({ project: 'TMS', role: 'dev', chat: 'TMS', model: 'big' })).changed, { model: { from: 'small', to: 'big' } }); assert.equal(e.db.get('roles', e.dev.id).model, 'small', 'only that chat');
  await assert.rejects(e.actions.set({ project: 'TMS', role: 'dev', chat: 'TMS', name: 'x' }), /name/);
  await assert.rejects(e.actions.set({ project: 'TMS', role: 'dev', colour: 'red' }), /colour/); await assert.rejects(e.actions.set({ project: 'TMS', role: 'Manager', instructions: 'x' }), /instructions/);
  const access = await e.actions.set({ project: 'TMS', access: { Macbook: { write: 'none' } } });
  assert.deepEqual(access.changed.access, { from: { Macbook: { read: 'all', write: 'project' } }, to: { Macbook: { read: 'all', write: 'none' } } });
  await e.actions.set({ project: 'TMS', access: { Server: { read: 'none' } } }); assert.deepEqual(e.db.get('projects', 'p1').deviceAccess, { n2: { read: 'all', write: 'none' }, n1: { read: 'none', write: 'project' } }, 'other devices keep theirs');
  for (const bad of [{ Macbook: { write: 'everything' } }, { Macbook: {} }, { Phone: { read: 'all' } }, {}]) await assert.rejects(e.actions.set({ project: 'TMS', access: bad }));
  assert.deepEqual((await e.actions.set({ project: 'TMS', notes: 'new notes' })).changed.notes, { from: 'about TMS', to: 'new notes' }); assert.equal(e.db.get('projects', 'p1').name, 'TMS');
  assert.deepEqual((await e.actions.set({ project: 'TMS', followup: 45 })).changed.followup.to, 45); assert.deepEqual((await e.actions.set({ project: 'TMS', followup: false })).changed, { followup: { from: 45, to: false } });
  assert.deepEqual((await e.actions.set({ project: 'TMS', chat: 'TMS', title: 'Main', notes: 'only here' })).changed, { title: { from: 'TMS', to: 'Main' }, notes: { from: null, to: 'only here' } });
  const made = await e.actions.set({ project: 'TMS', role: 'tester', create: true, device: 'Server', cli: 'claude', model: 'small', instructions: 'test it' }); assert.deepEqual([made.created.name, made.created.model], ['tester', 'small']);
  assert.equal(made.created.permission, 'device');
  await e.actions.set({ project: 'TMS', role: 'tester', archive: true }); await assert.rejects(e.actions.set({ project: 'TMS', role: 'tester', model: 'big' }));
  for (const bad of [null, [], {}, { project: 'TMS' }, { project: 'hidden', notes: 'x' }]) await assert.rejects(e.actions.set(bad));
});

test('the same words go again once the first message was taken back, and to another role or as the assistant\'s own at any time', async () => {
  const e = env(), send = more => e.actions.call(e.run, { project: 'TMS', role: 'dev', text: 'rebuild it', ...more });
  const first = await send(); assert.equal((await send()).id, first.id);
  assert.notEqual((await send({ role: 'Manager' })).id, first.id); assert.notEqual((await send({ own: true })).id, first.id);
  await e.actions.call(e.run, { withdraw: first.id });
  const again = await send(); assert.notEqual(again.id, first.id); assert.equal((await send()).id, again.id);
  // A message two roles took, one of whom began: the answer names who keeps it.
  const both = e.db.get('roomMessages', (await e.actions.call(e.run, { project: 'TMS', text: '@dev @Manager look at it' })).id); assert.equal(both.taskIds.length, 2);
  const begun = e.db.get('tasks', both.taskIds.find(id => e.db.get('tasks', id).roleId === e.dev.id)); e.db.put('tasks', { ...begun, status: 'in_progress', currentRunId: 'x' });
  const back = await e.actions.call(e.run, { withdraw: both.id }); assert.equal(back.withdrawn, false); assert.match(back.note, /dev/); assert.doesNotMatch(back.note, /Manager/);
});

test('words that cannot join the running turn stay sent, and the answer says so', async () => {
  const e = env(); e.db.put('runs', { id: 'run1', projectId: 'p1', conversationId: 'p1', roleId: e.dev.id, roleSnapshot: { name: 'dev' }, nodeId: 'n1', status: 'running', createdAt: new Date().toISOString() });
  const sent = await e.actions.call(e.run, { project: 'TMS', role: 'dev', text: 'use the new index', now: true });
  assert.equal(sent.sent, true); assert.match(sent.note, /queued.*the device is away/); assert.equal(e.db.get('roomMessages', sent.id).text, 'use the new index');
});

test('stopping reaches a turn the device has not taken yet, and what a session has queued', async () => {
  const e = env(); for (const [id, status] of [['a', 'queued'], ['b', 'reconciling']]) e.db.put('runs', { id, taskId: `task-${id}`, projectId: 'p1', conversationId: 'p1', roleId: e.dev.id, roleSnapshot: { name: 'dev' }, nodeId: 'n1', status, createdAt: new Date().toISOString() });
  assert.equal((await e.actions.call(e.run, { project: 'TMS', stop: true })).stopped.length, 2);
  for (const [id, status] of [['t1', 'starting'], ['t2', 'waiting'], ['t3', 'waiting']]) e.db.put('nativeTurns', { id, clientTurnId: id, nodeId: 'n1', runtime: 'claude', sessionId: 'session-0001', status, prompt: id, createdAt: new Date().toISOString() });
  assert.deepEqual((await e.actions.call(e.run, { session: 'session-0001', stop: true })).stopped.map(s => s.was), ['queued', 'queued', 'running']);
  assert.deepEqual(['t1', 't2', 't3'].map(id => e.db.get('nativeTurns', id).status), ['stopping', 'cancelled', 'cancelled']);
});

test('a setting names one thing, and what cannot be undone names it in full', async () => {
  const e = env(), role = { project: 'TMS', role: 'dev' };
  for (const two of [{ ...role, timer: 't', enabled: false }, { ...role, session: 'session-0001', model: 'small' }, { project: 'TMS', session: 'session-0001', model: 'small' }, { project: 'TMS', chat: 'TMS', timer: 't', enabled: false }]) await assert.rejects(e.actions.set(two), /one thing/);
  await assert.rejects(e.actions.set({ project: 'TMS', role: 'de', archive: true }), /dev/); assert.ok(!e.db.get('roles', e.dev.id).archivedAt);
  assert.equal((await e.actions.set({ project: 'TMS', role: 'de', enabled: false })).role, 'dev', 'a part of the name is enough for the rest');
  for (const id of ['j1', 'j2']) e.db.put('scheduledJobs', { id, projectId: 'p1', conversationId: 'p1', name: 'Nightly', revision: 1, enabled: true });
  await assert.rejects(e.actions.set({ project: 'TMS', timer: 'nightly', enabled: false }), /\(j1\).*\(j2\)/); await assert.rejects(e.actions.set({ project: 'TMS', timer: 'Night', delete: true }), /Nightly/);
  await assert.rejects(e.actions.set({ project: 'TMS', timer: 'j1', delete: true, enabled: false }), /Usage/);
  await assert.rejects(e.actions.set({ ...role, cli: 'codex' }), /cli/);
});

test('a scheduled job of a project is made and changed in words, with only what changes', async () => {
  const e = env(), job = () => e.db.listProject('scheduledJobs', 'p1')[0];
  const made = await e.actions.set({ project: 'TMS', timer: 'Nightly', create: true, for: 'dev', text: 'Run the tests and name what fails', type: 'daily', time: '02:30', timezone: 'UTC' });
  assert.deepEqual([made.chat, made.created.for, made.created.text, made.created.type, made.created.time], ['TMS', 'dev', 'Run the tests and name what fails', 'daily', '02:30']); assert.ok(made.created.nextRunAt);
  await assert.rejects(e.actions.set({ project: 'TMS', timer: 'nightly', create: true, text: 'x', type: 'interval', intervalMinutes: 30 }), /Nightly|nightly/); assert.equal(e.db.listProject('scheduledJobs', 'p1').length, 1);
  const moved = await e.actions.set({ project: 'TMS', timer: 'Nightly', time: '03:00' }); assert.deepEqual(moved.changed.time, { from: '02:30', to: '03:00' }); assert.deepEqual(Object.keys(moved.changed).sort(), ['nextRunAt', 'time']);
  await e.actions.set({ project: 'TMS', timer: 'Nightly', name: 'Tests', for: 'manager', type: 'interval', intervalMinutes: 60 }); assert.deepEqual([job().name, job().roleId, job().schedule.type, job().description], ['Tests', 'boss-p1', 'interval', 'Run the tests and name what fails']);
  assert.deepEqual((await e.actions.set({ project: 'TMS', timer: 'Tests', enabled: false })).changed, { enabled: { from: true, to: false } });
  await e.actions.set({ project: 'TMS', timer: 'Tests', text: 'Only the login tests' }); assert.equal(job().enabled, false, 'a paused one stays paused');
  await e.actions.set({ project: 'TMS', timer: 'Report', create: true, text: 'Say what is open', type: 'once', onceAt: '2099-01-01T09:00:00Z' }); assert.equal(e.db.listProject('scheduledJobs', 'p1').find(j => j.name === 'Report').roleId, 'boss-p1', 'the manager unless the user named a role');
  for (const bad of [{ timer: 'Tests', create: true, enabled: false }, { timer: 'Tests', time: '09:00', delete: true }, { timer: 'New', create: true, type: 'daily', time: '09:00' }, { timer: 'New', create: true, text: 'x' }, { timer: 'New', create: true, text: 'x', type: 'when', command: 'true' }]) await assert.rejects(e.actions.set({ project: 'TMS', ...bad }));
  assert.equal(e.db.listProject('scheduledJobs', 'p1').length, 2);
});

test('model, effort and rights are checked before a role is saved; its instructions do not need its device', async () => {
  const e = env(), role = { project: 'TMS', role: 'dev' };
  await assert.rejects(e.actions.set({ ...role, effort: 'huge' }), /low, high/); await assert.rejects(e.actions.set({ ...role, model: 'small', effort: 'high' }), /low/); await assert.rejects(e.actions.set({ ...role, chat: 'TMS', effort: 'huge' }), /low, high/);
  assert.equal(e.db.get('roles', e.dev.id).revision, e.dev.revision, 'nothing was saved');
  await e.actions.set({ ...role, chat: 'TMS', model: 'small' }); assert.deepEqual((await e.actions.set({ ...role, effort: 'low' })).keptIn, ['TMS'], 'a chat with its own model does not follow');
  e.db.put('workers', { ...e.db.get('workers', 'n1'), runtimes: [] });
  assert.deepEqual((await e.actions.set({ ...role, instructions: 'only tests' })).changed, { instructions: { from: 'write code', to: 'only tests' } });
  const both = await e.actions.set({ ...role, instructions: 'only docs', model: 'big', name: 'writer' }); assert.deepEqual(both.changed, { instructions: { from: 'only tests', to: 'only docs' } }); assert.deepEqual(Object.keys(both.failed), ['model, name']);
  assert.deepEqual([e.db.get('roles', e.dev.id).name, e.db.get('roles', e.dev.id).effort], ['dev', 'low'], 'a device that names no efforts does not take the role\'s away');
  // A role confined to its project does not get the whole of another device on the way.
  const safe = e.rooms.saveRole('p2', { name: 'safe', nodeId: 'n2', runtime: 'claude', model: 'big', effort: null, enabled: true, instructions: '', permissionScope: 'device' }); e.db.put('roles', { ...safe, runtime: 'codex', nodeId: 'n1', permissionScope: 'project' });
  await assert.rejects(e.actions.set({ project: 'TMS Reports', role: 'safe', device: 'Macbook' }), /permission/);
});

test('what is saved stays when a later field is refused, and the answer names both', async () => {
  const e = env(); e.db.put('groupConversations', { id: 'c2', projectId: 'p1', title: 'Invoices', createdAt: new Date().toISOString() });
  await assert.rejects(e.actions.set({ project: 'TMS', notes: 'new', followup: 30 }), /Invoices/); assert.equal(e.db.get('projects', 'p1').description, 'about TMS', 'an open question comes before the first change');
  const half = await e.actions.set({ project: 'TMS', name: 'TMS 2', notes: 'x'.repeat(13000) }); assert.deepEqual(half.changed, { name: { from: 'TMS', to: 'TMS 2' } }); assert.ok(half.failed.notes);
  const session = await e.actions.set({ session: 'session-0001', fast: true, effort: 'high' }); assert.deepEqual(session.changed, { fast: { from: null, to: true }, effort: { from: null, to: 'high' } });
  assert.equal(e.requests.find(([, path, body]) => path.endsWith('/settings') && 'fast' in body)[2].model, 'big', 'the model the session runs');
  await assert.rejects(e.actions.set({ session: 'session-0001', model: 'none' }), /not available/);
});

test('names and rules match in either Chinese script, and words are kept in the script of the page', async () => {
  setLanguage('zh');
  try {
    const e = env(); e.db.put('projects', { ...e.db.get('projects', 'p1'), name: '\u8fd0\u8f93\u7cfb\u7edf' });
    const { id } = await e.actions.call(e.run, { project: '\u904b\u8f38\u7cfb\u7d71', role: 'dev', text: '\u9019\u500b\u5148\u505c' }); assert.equal(e.db.get('roomMessages', id).text, '\u8fd9\u4e2a\u5148\u505c');
    await e.actions.set({ rule: '\u4fdd\u7559\u6642\u9593\u9078\u77ed\u7684' }); assert.match(e.rules(), /\u4fdd\u7559\u65f6\u95f4\u9009\u77ed\u7684/);
    await e.actions.set({ rule: '\u6642\u9593', remove: true }); assert.equal(e.rules(), '- merge only after asking');
  } finally { setLanguage('en'); }
});

test('a rule the user states is kept, once, and can be dropped', async () => {
  const e = env();
  assert.equal((await e.actions.set({ rule: 'For how long to keep things,\n choose what saves space' })).added, true);
  assert.equal(e.rules(), '- merge only after asking\n- For how long to keep things, choose what saves space');
  assert.ok((await e.actions.set({ rule: 'merge only after asking' })).note);
  assert.equal((await e.actions.set({ rule: 'saves space', remove: true })).removed, 'For how long to keep things, choose what saves space'); assert.equal(e.rules(), '- merge only after asking');
  await assert.rejects(e.actions.set({ rule: 'nothing like it', remove: true }), /merge only after asking/);
  assert.deepEqual((await e.actions.set({ tell: { minutes: 30 } })).changed, { minutes: { from: 10, to: 30 } });
});

test('wb call and wb setup set say how they are written when they are not', async () => {
  assert.deepEqual(assistantCallInput(['--project', 'TMS', '--text', 'x', '--own', '--now']), { project: 'TMS', text: 'x', own: true, now: true });
  assert.deepEqual(assistantCallInput(['--stop', '--session', 'session-0001']), { stop: true, session: 'session-0001' }); assert.deepEqual(assistantCallInput(['--withdraw', 'm1']), { withdraw: 'm1' });
  for (const bad of [[], ['--item', '3'], ['--role', 'dev', '--text', 'x'], ['--item', '3', '--text', 'a', '--file', 'b'], ['--item', '3', '--text', 'a', '--now'], ['--item', '3', '--project', 'p', '--text', 'a'], ['--stop'], ['--stop', '--item', '3', '--text', 'x'], ['--withdraw', 'm1', '--text', 'x'], ['--session', 's', '--role', 'r', '--text', 'x']]) assert.throws(() => assistantCallInput(bad), undefined, bad.join(' '));
  assert.deepEqual(await setupChange(['{"rule":"x"}']), { rule: 'x' }); for (const bad of [[], ['x'], ['[1]'], ['{}', '{}']]) await assert.rejects(setupChange(bad));
});

test('a chat or session opens on the user\'s page, and the answer says when none is open', async () => {
  const e = env(), other = new GroupConversations(e.db).create('p1', { requestId: '11111111-1111-4111-8111-111111111111', sourceConversationId: 'p1', title: 'Billing' });
  assert.deepEqual(await e.actions.set({ project: 'tms', chat: 'billing', open: true }, e.run), { project: 'TMS', chat: 'Billing', opened: true });
  assert.deepEqual(await e.actions.set({ session: 'session-0001', open: true }, e.run), { session: 'Fix the login', opened: true });
  assert.deepEqual(e.shown, [{ projectId: 'p1', conversationId: other.id }, { nodeId: 'n1', runtime: 'claude', sessionId: 'session-0001', entryId: 'e1' }]);
  // Which of several chats has to be said; a project with one chat opens that one.
  await assert.rejects(e.actions.set({ project: 'TMS', open: true }, e.run), /Billing/);
  assert.equal((await e.actions.set({ project: 'TMS Reports', open: true }, e.run)).opened, true);
  await assert.rejects(e.actions.set({ project: 'hidden', open: true }, e.run)); await assert.rejects(e.actions.set({ session: 'nope', open: true }, e.run), /nope/);
  await assert.rejects(e.actions.set({ project: 'TMS', chat: 'Billing', title: 'x', open: true }, e.run), /title/); await assert.rejects(e.actions.set({ session: 'session-0001', open: false }, e.run), /wb setup set/);
  e.closePage(); assert.equal((await e.actions.set({ session: 'session-0001', open: true }, e.run)).opened, false);
});

test('a new group chat and a new project are made once, take the first words, and never double a name', async () => {
  const e = env(), chat = { project: 'TMS', chat: 'Release 3', create: true, text: 'plan the release', open: true };
  const made = await e.actions.set(chat, e.run), again = await e.actions.set(chat, e.run), id = e.shown[0].conversationId;
  assert.deepEqual([made.created, made.opened, made.message.roles, again.message.id === made.message.id], [true, true, ['Manager'], true]);
  assert.equal(new GroupConversations(e.db).list('p1').length, 2); assert.equal(e.db.get('roomMessages', made.message.id).conversationId, id);
  await assert.rejects(e.actions.set({ ...chat, chat: 'release 3' }, { id: 'r2' }), /release 3/);
  const project = { project: 'Hotel', create: true, device: 'macbook', cli: 'codex', model: 'big', effort: 'high', notes: 'a kiosk', folder: '/work/hotel-app', text: 'start' };
  const first = await e.actions.set(project, e.run), body = e.requests.find(([, path]) => path === '/api/projects')[2];
  assert.deepEqual([first.folder, first.opened, first.message.roles], ['/work/hotel-app', undefined, ['Manager']]);
  assert.deepEqual({ ...body, requestId: null }, { requestId: null, name: 'Hotel', description: 'a kiosk', folderName: 'hotel-app', localRoot: '/work/hotel-app', supervisor: { nodeId: 'n2', runtime: 'codex', model: 'big', effort: 'high', permissionScope: 'device' } });
  await assert.rejects(e.actions.set({ ...project, project: 'Lobby', device: 'Server' }, e.run), /folder/);
  // Home knows the id of a repeated request. After a folder that could not be taken the next try has an id of its own.
  await e.actions.set(project, e.run); const ids = () => e.requests.filter(([, path]) => path === '/api/projects').map(([, , b]) => b.requestId); assert.equal(new Set(ids()).size, 1);
  e.db.put('folderPreparations', { id: `n2:${ids()[0]}`, status: 'cancelled' }); e.db.remove('projects', ids()[0]); await e.actions.set(project, e.run); assert.equal(new Set(ids()).size, 2);
  await assert.rejects(e.actions.set({ project: 'tms', create: true, device: 'Server', cli: 'claude', model: 'big' }, e.run), /tms/);
  await assert.rejects(e.actions.set({ project: 'New', create: true, device: 'Server', cli: 'claude' }, e.run), /model/); await assert.rejects(e.actions.set({ project: 'New', create: true, device: 'Server', cli: 'claude', model: 'huge' }, e.run), /big, small/);
  await assert.rejects(e.actions.set({ project: ' ', create: true, device: 'Server', cli: 'claude', model: 'big' }, e.run), /80/);
});

test('a new session takes its model and first words once its CLI has greeted', async () => {
  const e = env(), made = await e.actions.set({ session: 'Tidy the docs', create: true, device: 'Macbook', cli: 'claude', model: 'big', effort: 'high', text: 'start with the README', open: true }, e.run);
  assert.deepEqual([made.session, made.folder, made.opened, made.model, made.effort, made.message.sent], ['new-session', '/work/native-sessions', true, 'big', 'high', true]);
  assert.deepEqual(e.sent, [['new-session', 'start with the README', 'user']]); assert.equal(e.shown[0].sessionId, 'new-session');
  assert.deepEqual(e.requests.map(([, path, body]) => [path.split('/').at(-1), body.action || body.model || body.effort || '']), [['default-folder', ''], ['terminal', ''], ['terminal', 'start'], ['settings', 'big'], ['settings', 'high']]);
  // The same request of that turn finds the session; nothing is started or said twice.
  await e.actions.set({ session: 'Tidy the docs', create: true, device: 'Macbook', cli: 'claude' }, e.run); assert.equal(e.requests.filter(([, path]) => path.endsWith('/terminal')).length, 2);
  const own = await e.actions.set({ session: 'Look at TMS', create: true, device: 'Server', cli: 'codex', project: 'TMS' }, { id: 'r2' });
  assert.notEqual((await e.actions.set({ session: 'Tidy the docs', create: true, device: 'Macbook', cli: 'codex' }, e.run)).cli, 'claude'); assert.equal(e.requests.filter(([, path, body]) => path.endsWith('/terminal') && body.title === 'Tidy the docs').length, 2, 'another CLI is another session');
  // Asked again after the answer was lost: the model is set and the words are there, so nothing is refused or repeated.
  const settings = e.requests.filter(([, path]) => path.endsWith('/settings')).length; await e.actions.set({ session: 'Tidy the docs', create: true, device: 'Macbook', cli: 'claude', model: 'big', effort: 'high' }, e.run); assert.equal(e.requests.filter(([, path]) => path.endsWith('/settings')).length, settings);
  e.db.put('workers', { ...e.db.get('workers', 'n1'), runtimes: [{ type: 'claude', available: false, supported: true, reason: 'signed out', models: [] }, e.db.get('workers', 'n1').runtimes[1]] }); await assert.rejects(e.actions.set({ session: 'x', create: true, device: 'Server', cli: 'claude' }, e.run), /signed out.*codex/);
  assert.equal(own.folder, '/work/p1/native-sessions/Look at TMS'); assert.equal(own.message, undefined);
  await assert.rejects(e.actions.set({ session: 'x', create: true, cli: 'claude' }, e.run), /device/); await assert.rejects(e.actions.set({ session: 'x', create: true, device: 'Macbook', cli: 'claude', model: 'huge' }, e.run), /big, small/);
  await assert.rejects(e.actions.set({ session: 'x', project: 'TMS', title: 'y' }, e.run)); await assert.rejects(e.actions.set({ session: 'x', project: 'TMS', chat: 'TMS', create: true }, e.run));
});

test('a CLI that does not start leaves nothing running, and one that takes long is said to have no message yet', async () => {
  const e = env(), wish = { session: 'Try', create: true, device: 'Server', cli: 'claude', text: 'go' }; e.breakStart(true);
  await assert.rejects(e.actions.set(wish, e.run), /did not start/); assert.deepEqual(e.db.list('terminalSessions').map(s => s.status), ['released']);
  e.breakStart(false); assert.equal((await e.actions.set(wish, e.run)).message.sent, true); assert.equal(e.db.list('nativeCatalogEntries').length, 1, 'a second try takes the same entry');
  const slow = env(), settle = slow.actions.settle; slow.actions.settle = async () => {};
  const late = await slow.actions.set(wish, slow.run); assert.equal(late.sent, false); assert.match(late.note, /first message/); assert.deepEqual(slow.sent, []);
  slow.actions.settle = settle; assert.equal((await slow.actions.set(wish, slow.run)).message.sent, true);
  // A CLI that ends without a session: said so, and the next try starts a new one.
  const lost = env(), end = lost.actions.settle; lost.actions.settle = async () => { for (const s of lost.db.list('terminalSessions')) lost.db.put('terminalSessions', { ...s, status: 'released' }); };
  await assert.rejects(lost.actions.set({ ...wish, cli: 'codex' }, lost.run), /ended before/); lost.actions.settle = end;
  assert.equal((await lost.actions.set({ ...wish, cli: 'codex' }, lost.run)).message.sent, true); assert.equal(lost.db.list('nativeCatalogEntries').length, 2);
  // Asked twice at the same moment, it is made once.
  const twice = env(), both = await Promise.all([twice.actions.set(wish, twice.run), twice.actions.set(wish, twice.run)]);
  assert.equal(both[0].session, both[1].session); assert.equal(twice.db.list('terminalSessions').length, 1);
});
