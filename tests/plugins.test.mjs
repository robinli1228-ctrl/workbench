// Plugins: a remote MCP server the owner connects in Settings → Plugins. Home makes every call and keeps the token; roles read
// about it and use it with `wb plugin` only while it is on, and nothing a share-link guest asked for may use one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { CredentialStore } from '../src/hosting.mjs';
import { McpClient, Plugins, parseMcpConfig, pluginLookup } from '../src/plugins.mjs';
import { guestTurn } from '../src/assistant-matters.mjs';
import { RoleCalls } from '../src/role-calls.mjs';
import { RoleSteering, settleGroupSupplement } from '../src/role-steering.mjs';
import { Rooms } from '../src/rooms.mjs';
import { createAgentCalls } from '../src/agent-calls.mjs';
import { reassignRequest } from '../src/session-queue.mjs';
import { ScheduledJobs } from '../src/scheduled-jobs.mjs';
import { freezeExecutionConfiguration } from '../src/execution-configuration.mjs';
import { executionInstructionComponents, instructionDelivery } from '../src/run-input.mjs';
import { runWithLanguage } from '../src/i18n.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), TOKEN = 'test-token-value';
const TOOLS = [
  { name: 'search', description: 'Find files and notes', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string', description: 'Words\nto find' }, sources: { type: 'array', items: { type: 'string', enum: ['files', 'mail'] } }, limit: { type: 'integer' } } } },
  { name: 'get', description: 'Read one result', inputSchema: { type: 'object', required: ['ref'], properties: { ref: { type: 'string' } } } }
];
/** A small MCP server: `mode` picks how it answers; every request is kept. */
async function server(t, { mode = 'json', session = null } = {}) {
  const state = { mode, session, seen: [], tools: TOOLS };
  const http = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw); state.seen.push({ method: message.method, params: message.params, headers: req.headers });
    if (state.hold && message.method === 'tools/list') await state.hold;
    if (state.mode === 'redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:1/' }); return res.end(); }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); return res.end('no'); }
    if (state.session && message.method !== 'initialize' && req.headers['mcp-session-id'] !== state.session) { res.writeHead(404); return res.end(); }
    if (message.id === undefined) { res.writeHead(202); return res.end(); }
    const call = message.params?.arguments || {};
    const answer = message.method === 'initialize' ? { result: { protocolVersion: '2025-06-18', serverInfo: { name: 'demo', title: 'Demo library' }, instructions: 'Private notes of the owner.' } }
      : message.method === 'tools/list' ? { result: message.params.cursor ? { tools: state.tools.slice(1) } : { tools: state.tools.slice(0, 1), ...(state.tools.length > 1 ? { nextCursor: 'next' } : {}) } }
      : call.query === 'fail' ? { result: { isError: true, content: [{ type: 'text', text: 'bad query' }] } }
      : call.query === 'rpc' ? { error: { code: -32602, message: 'wrong parameter' } }
      : { result: { content: [{ type: 'text', text: `found ${call.query || call.ref}` }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] } };
    const body = JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer });
    const headers = state.session && message.method === 'initialize' ? { 'Mcp-Session-Id': state.session } : {};
    if (state.mode === 'sse') { res.writeHead(200, { 'Content-Type': 'text/event-stream', ...headers }); res.write(': ping\n\n'); res.write(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ${body.slice(0, 20)}`); return res.write(`${body.slice(20)}\n\n`); }
    res.writeHead(200, { 'Content-Type': 'application/json', ...headers }); res.end(body);
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  state.url = `http://127.0.0.1:${http.address().port}/mcp`;
  state.config = (name = 'library', token = TOKEN) => JSON.stringify({ mcpServers: { [name]: { type: 'http', url: state.url, headers: { Authorization: `Bearer ${token}` } } } });
  return state;
}
function setup(t) {
  const db = new Store(':memory:'), folder = mkdtempSync(join(tmpdir(), 'wb-plugins-'));
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  return { db, folder, plugins: new Plugins({ db, credentials: new CredentialStore(folder) }) };
}
const english = run => () => runWithLanguage('en', run);

test('the configuration is read as MCP clients write it, one HTTP server only', english(() => {
  assert.deepEqual(parseMcpConfig('{"mcpServers":{"a":{"url":"https://example.com/mcp"}}}'), { name: 'a', url: 'https://example.com/mcp', headers: {} });
  assert.equal(parseMcpConfig('{"a-1":{"url":"http://example.com/mcp","headers":{"X-Key":"v"}}}').headers['X-Key'], 'v');
  for (const [text, reason] of [['nope', /as JSON/], ['[]', /as JSON/], ['{"mcpServers":{}}', /exactly one/], ['{"a":{"url":"https://e.com"},"b":{"url":"https://e.com"}}', /exactly one/],
    ['{"a":{"command":"npx"}}', /http or https/], ['{"a":{"url":"file:///etc/passwd"}}', /http or https/], ['{"a":{"url":"https://u:p@e.com"}}', /http or https/],
    ['{"a b":{"url":"https://e.com"}}', /server name/], ['{"a":{"url":"https://e.com","headers":{"X":"a\\r\\nb"}}}', /headers/]]) assert.throws(() => parseMcpConfig(text), reason, text);
}));

test('adding connects first; the token stays in the private file and out of the record and the page', t => runWithLanguage('en', async () => {
  const { db, folder, plugins } = setup(t), mcp = await server(t);
  await assert.rejects(plugins.save({ config: mcp.config('library', 'wrong') }), /refused the token/);
  assert.equal(db.list('plugins').length, 0, 'what does not answer is not saved');
  assert.deepEqual(readdirSync(folder), []);
  const saved = await plugins.save({ config: mcp.config() });
  assert.deepEqual(saved.tools.map(tool => [tool.name, tool.readOnly]), [['search', true], ['get', false]], 'every page of tools');
  assert.equal(saved.purpose, 'Private notes of the owner.');
  assert.equal(saved.title, 'Demo library');
  for (const value of [saved, plugins.list(), db.list('plugins')]) assert.doesNotMatch(JSON.stringify(value), /test-token-value|\/mcp/);
  const file = join(folder, readdirSync(folder)[0]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).headers.Authorization, `Bearer ${TOKEN}`);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  await assert.rejects(plugins.save({ config: mcp.config() }), /already exists/);
  await plugins.remove(saved.id);
  assert.deepEqual([db.list('plugins').length, readdirSync(folder).length], [0, 0], 'deleting leaves nothing behind');
}));

test('a role reads the usage and gets text back; errors of the tool, the call and the server are told apart', t => runWithLanguage('en', async () => {
  const { db, plugins } = setup(t), mcp = await server(t);
  await assert.rejects(plugins.guide(), /No plugin is turned on/);
  const { id } = await plugins.save({ config: mcp.config() }), read = mcp.seen.length;
  assert.match(await plugins.guide(), /wb plugin NAME\):\n- library: Private notes of the owner\.$/);
  await assert.rejects(plugins.guide('other'), /there are: library/);
  const guide = await plugins.guide('library');
  assert.equal(mcp.seen.length, read, 'tools read moments ago are not asked for again');
  assert.match(guide, /^library \(Demo library\)\nPrivate notes/);
  assert.match(guide, /- search {2}Find files and notes\n {4}query\* string {2}Words to find\n {4}sources \[files\|mail\]\n {4}limit integer/);
  assert.match(guide, /wb plugin library TOOL/);
  assert.deepEqual(await plugins.call({ name: 'library', tool: 'search', input: { query: 'boat' } }), { text: 'found boat\n[image/png content not shown]' });
  assert.deepEqual(await plugins.call({ name: 'library', tool: 'search', input: { query: 'fail' } }), { text: 'bad query', failed: true });
  await assert.rejects(plugins.call({ name: 'library', tool: 'search', input: { query: 'rpc' } }), /reported an error: wrong parameter/);
  await assert.rejects(plugins.call({ name: 'library', tool: 'drop' }), /there are: search, get/);
  await assert.rejects(plugins.call({ name: 'other', tool: 'get' }), /there are: library/);
  await assert.rejects(plugins.call({ name: 'library', tool: 'get', input: [] }), /Usage/);
  assert.equal(mcp.seen.filter(item => item.method === 'initialize').length, 1, 'one connection serves the calls');
  assert.equal(mcp.seen.at(-1).headers['mcp-protocol-version'], '2025-06-18');
  mcp.tools = [TOOLS[0], { name: 'day', description: 'One day' }]; db.put('plugins', { ...db.get('plugins', id), checkedAt: '2026-01-01T00:00:00.000Z' });
  assert.match(await plugins.guide('library'), /- day {2}One day$/, 'tools the server changed since are read again when a role asks');
  mcp.tools = TOOLS; await plugins.check(id);
  mcp.mode = 'redirect';
  await assert.rejects(plugins.call({ name: 'library', tool: 'get', input: { ref: 'x' } }), /HTTP 302/);
  assert.equal(mcp.seen.at(-1).method, 'tools/call', 'the token never follows a redirect');
}));

test('event-stream answers and a session the server forgot both work', t => runWithLanguage('en', async () => {
  const { plugins } = setup(t), mcp = await server(t, { mode: 'sse', session: 's1' });
  await plugins.save({ config: mcp.config() });
  assert.match((await plugins.call({ name: 'library', tool: 'get', input: { ref: 'a' } })).text, /^found a/);
  mcp.session = 's2';
  assert.match((await plugins.call({ name: 'library', tool: 'get', input: { ref: 'b' } })).text, /^found b/);
  assert.equal(mcp.seen.filter(item => item.method === 'initialize').length, 2);
}));

test('a tailnet name is asked of Tailscale first and connects with its own Host; other names go to the system', t => runWithLanguage('en', async () => {
  const { db, folder } = setup(t), mcp = await server(t), asked = [], refused = Object.assign(new Error('x'), { code: 'ENOTFOUND' });
  const system = (host, options, done) => { asked.push(`system ${host}`); done(refused); };
  const lookup = pluginLookup(async host => { asked.push(`tailscale ${host}`); if (host !== 'desk.example.ts.net') throw refused; return ['127.0.0.1']; }, system);
  const plugins = new Plugins({ db, credentials: new CredentialStore(folder), lookup }), at = name => mcp.config().replace('127.0.0.1', name);
  await plugins.save({ config: at('desk.example.ts.net') });
  assert.deepEqual([...new Set(asked)], ['tailscale desk.example.ts.net']);
  assert.match(mcp.seen[0].headers.host, /^desk\.example\.ts\.net:\d+$/);
  asked.length = 0;
  await assert.rejects(plugins.save({ config: at('gone.example.ts.net') }), /cannot be reached from the Home device \(ENOTFOUND\)/);
  await assert.rejects(plugins.save({ config: at('demo.invalid') }), /ENOTFOUND/);
  assert.deepEqual(asked, ['tailscale gone.example.ts.net', 'system gone.example.ts.net', 'system demo.invalid']);
}));

test('a server that hangs is given up on in time and one that hangs up is named', t => runWithLanguage('en', async () => {
  let hang = true;
  const http = createServer((req, res) => { if (!hang) return req.socket.destroy(); res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{'); });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const client = new McpClient({ url: `http://127.0.0.1:${http.address().port}/`, headers: {} });
  client.connection = { protocol: '2025-06-18', session: null };
  await assert.rejects(client.request('tools/call', {}, 200), /did not answer in time/);
  hang = false;
  await assert.rejects(client.request('tools/call', {}, 2000), /cannot be reached from the Home device \(ECONNRESET\)/);
}));

test('editing keeps the configuration unless a new one is given; a failed check keeps the known tools', t => runWithLanguage('en', async () => {
  const { plugins } = setup(t), mcp = await server(t), { id } = await plugins.save({ config: mcp.config(), purpose: 'My library' });
  const before = mcp.seen.length;
  assert.deepEqual([(await plugins.save({ id, purpose: 'Notes' })).purpose, mcp.seen.length], ['Notes', before], 'no call for a change of words');
  mcp.tools = TOOLS.slice(0, 1);
  const checked = await plugins.check(id);
  assert.deepEqual([checked.tools.length, checked.purpose, checked.error], [1, 'Notes', null]);
  const renamed = await plugins.save({ id, config: mcp.config('notes') });
  assert.deepEqual([renamed.id, renamed.name, renamed.purpose], [id, 'notes', 'Notes']);
  mcp.mode = 'redirect';
  const failed = await plugins.check(id);
  assert.equal(failed.tools.length, 1); assert.match(failed.error, /HTTP 302/);
  assert.equal((await plugins.save({ id, enabled: false })).enabled, false);
  await assert.rejects(plugins.call({ name: 'notes', tool: 'search' }), /No plugin is turned on/);
  await assert.rejects(plugins.save({ id, host: 'x' }), /as JSON/);
}));

test('an edit or a check that is still connecting neither brings back a deleted plugin nor undoes a newer configuration', t => runWithLanguage('en', async () => {
  const { db, folder, plugins } = setup(t), fast = await server(t), slow = await server(t);
  const held = () => { let release; slow.hold = new Promise(resolve => { release = resolve; }); return release; };
  const reached = async count => { while (slow.seen.filter(item => item.method === 'tools/list').length < count) await new Promise(resolve => setTimeout(resolve, 5)); };
  const { id } = await plugins.save({ config: fast.config() });
  let release = held();
  const edit = plugins.save({ id, config: slow.config() }); edit.catch(() => {});
  await reached(1); await plugins.remove(id); release();
  await assert.rejects(edit, /no longer exists/);
  assert.deepEqual([db.list('plugins').length, readdirSync(folder), plugins.clients.size], [0, [], 0]);
  // Two pages at once: an edit whose writing has begun is complete before the deletion starts.
  const again = await plugins.save({ config: fast.config() });
  await Promise.all([plugins.save({ id: again.id, purpose: 'words' }), plugins.remove(again.id)]);
  assert.deepEqual([db.list('plugins').length, readdirSync(folder)], [0, []]);
  // A check of the old server answers after a new configuration was saved, or after the plugin is gone.
  slow.hold = null;
  const old = await plugins.save({ config: slow.config() }), last = await plugins.save({ config: slow.config('last') });
  slow.tools = TOOLS.slice(0, 1); release = held();
  const lists = slow.seen.filter(item => item.method === 'tools/list').length, check = plugins.check(old.id), gone = plugins.check(last.id); gone.catch(() => {});
  await reached(lists + 2); await plugins.save({ id: old.id, config: fast.config('moved') }); await plugins.remove(last.id); release();
  const checked = await check;
  assert.deepEqual([checked.name, checked.tools.length], ['moved', 2]);
  assert.match((await plugins.call({ name: 'moved', tool: 'get', input: { ref: 'a' } })).text, /^found a/);
  await assert.rejects(gone, /no longer exists/);
  assert.deepEqual([db.list('plugins').map(plugin => plugin.name), readdirSync(folder).length], [['moved'], 1]);
}));

test('roles hear of plugins only while one is on; turning it off revokes the line in the same session', t => runWithLanguage('en', async () => {
  const { db, plugins } = setup(t), mcp = await server(t);
  db.put('projects', { id: 'p', name: 'Demo' });
  db.put('roles', { id: 'r', projectId: 'p', nodeId: 'w', name: 'Builder', runtime: 'claude', model: 'm', enabled: true, instructions: 'Build things.' });
  const turn = id => { db.put('runs', { id, projectId: 'p', nodeId: 'w', roleId: 'r', roleSessionId: 's', status: 'queued', minimalInstructions: 1, roleSnapshot: { id: 'r', name: 'Builder', runtime: 'claude' } });
    const configuration = freezeExecutionConfiguration(db, id); return { configuration, components: executionInstructionComponents({ run: db.get('runs', id), configuration }) }; };
  const none = turn('a');
  assert.equal(Object.hasOwn(none.configuration, 'plugins'), false); assert.equal(none.components.plugins, '');
  const { id } = await plugins.save({ config: mcp.config() }), on = turn('b');
  assert.equal(on.components.plugins, 'Plugins the user connected (tools and usage: wb plugin NAME):\n- library: Private notes of the owner.');
  assert.equal(on.components.platform, none.components.platform, 'the platform prompt is untouched');
  await plugins.save({ id, enabled: false });
  const off = turn('c'), run = { resumeNativeSessionId: 'n', roleSessionId: 's', projectId: 'p', nodeId: 'w' };
  const deliver = (runtime, components, prior) => instructionDelivery({ runtime, run, instructions: 'x', components, prior: { status: 'succeeded', configurationState: 'applied', configurationEventProtocol: 1, projectId: 'p', nodeId: 'w', roleSessionId: 's', nativeSession: { id: 'n' }, instructionComponents: prior } });
  for (const runtime of ['claude', 'codex', 'grok', 'agy']) {
    const text = result => runtime === 'agy' ? result.instructions : result.configurationUpdate;
    const first = deliver(runtime, none.components, {}).components, added = deliver(runtime, on.components, first);
    assert.match(text(added), /wb plugin NAME/, runtime);
    assert.equal(text(deliver(runtime, on.components, added.components)), '', `${runtime}: not sent twice`);
    assert.match(text(deliver(runtime, off.components, added.components)), /plugins requirements are revoked/, runtime);
    assert.equal(text(deliver(runtime, off.components, first)), '', `${runtime}: nothing to revoke`);
  }
}));

test('work a share-link guest asked for is recognised through calls, joined messages and timers', t => {
  const { db } = setup(t);
  db.put('projects', { id: 'p', name: 'Demo' });
  db.put('roles', { id: 'r', projectId: 'p', nodeId: 'w', name: 'Builder', runtime: 'claude', enabled: true });
  const message = (id, more = {}) => db.put('roomMessages', { id, projectId: 'p', sender: 'human', senderName: 'x', text: id, createdAt: '2026-01-01T00:00:00.000Z', ...more });
  const run = (id, more = {}) => db.put('runs', { id, projectId: 'p', roleId: 'r', status: 'running', ...more });
  message('mine'); message('theirs', { guest: true });
  const own = run('own', { sourceMessageId: 'mine' }), asked = run('asked', { sourceMessageId: 'theirs' });
  assert.deepEqual([guestTurn(db, own), guestTurn(db, asked)], [false, true]);
  db.put('coordinationRequests', { id: 'call', projectId: 'p', sourceRunId: 'asked', status: 'running' });
  assert.equal(guestTurn(db, run('called', { requestId: 'call' })), true, 'a role the guest’s role called');
  assert.equal(guestTurn(db, run('resumed', { sourceMessageId: 'mine', continuationRunId: 'called' })), true, 'the turn that carries on after a wait');
  assert.equal(guestTurn(db, run('quoting', { sourceMessageId: 'mine', sourceRunId: 'asked' })), false, 'the owner may quote what a guest asked');
  db.put('tasks', { id: 'joined', projectId: 'p', sourceMessageId: 'theirs', mergedIntoRunId: 'own', status: 'completed' });
  assert.equal(guestTurn(db, own), true, 'a guest wrote to the owner’s turn while it ran');
  const jobs = new ScheduledJobs(db, { post: (projectId, input) => { message(input.clientMessageId, { scheduledJobId: input.scheduledJobId }); return { message: db.get('roomMessages', input.clientMessageId), tasks: [] }; } }, { now: () => new Date() });
  for (const guest of [false, true]) {
    const job = jobs.save('p', { name: 'later', description: 'look it up', roleId: 'r', guest: true, schedule: { type: 'once', onceAt: new Date(Date.now() + 3600000).toISOString() } }, { guest });
    assert.equal(job.guest === true, guest, 'only Home says who set it');
    jobs.runNow('p', job.id);
    const fired = db.list('roomMessages').find(item => item.scheduledJobId === job.id), turn = run(`timer-${guest}`, { sourceMessageId: fired.id });
    assert.equal(guestTurn(db, turn), guest);
    db.remove('scheduledJobs', job.id);
    assert.equal(guestTurn(db, turn), guest, 'also after a one-time timer is gone');
  }
});

test('a guest’s words are followed into another role’s running turn, a batch, a reassigned call and a task handed back', () => {
  for (const guest of [true, false]) {
    const db = new Store(':memory:'), calls = new RoleCalls(db), rooms = new Rooms(db), steering = new RoleSteering(db, calls), at = '2026-01-01T00:00:00.000Z', common = { projectId: 'p', createdAt: at };
    db.put('projects', { id: 'p', name: 'Demo', supervisorRoleId: 'lead' });
    db.put('workspaces', { id: 'p:w', projectId: 'p', nodeId: 'w', localRoot: '/xxxxx' });
    db.put('workers', { id: 'w', name: 'xxxxx', capabilities: { groupSupplement: 1 } });
    for (const id of ['lead', 'builder', 'helper']) {
      const roleSnapshot = db.put('roles', { id, projectId: 'p', nodeId: 'w', name: id, runtime: 'claude', model: 'm', mode: 'workspace-write', enabled: true, systemSupervisor: id === 'lead' });
      if (id === 'helper') continue;
      // The owner gave the lead and the builder separate work; both turns are running.
      db.put('roomMessages', { ...common, id: `m-${id}`, sender: 'human', text: 'work', taskIds: [`t-${id}`] });
      db.put('tasks', { ...common, id: `t-${id}`, origin: 'chat', roleId: id, roleSnapshot, prompt: 'work', sourceMessageId: `m-${id}`, status: 'in_progress', currentRunId: id });
      db.put('runs', { ...common, id, taskId: `t-${id}`, roleId: id, roleSessionId: `s-${id}`, roleSnapshot, nodeId: 'w', sourceMessageId: `m-${id}`, status: 'running', lastSeq: 0 });
      calls.adoptTask(`t-${id}`);
    }
    const run = id => db.get('runs', id), lead = run('lead');
    db.put('roomMessages', { ...common, id: 'm-extra', sender: 'human', guest, text: 'update', taskIds: ['extra'] });
    db.put('tasks', { ...common, id: 'extra', origin: 'chat', status: 'ready', roleId: 'lead', roleSnapshot: lead.roleSnapshot, prompt: 'update', sourceMessageId: 'm-extra' });
    assert.ok(steering.supplement('p', 'extra').supplementing);
    assert.equal(guestTurn(db, lead), guest, 'being added');
    settleGroupSupplement(db, lead, 'supplement', { id: 'extra' });
    assert.equal(guestTurn(db, lead), guest, 'added');
    const wb = (role, requestId, kind) => createAgentCalls({ db, calls, rooms, steering, online: () => true }, lead, { role, requestId, kind, text: 'updated' }).requestId;
    assert.equal(guestTurn(db, run('builder')), false, 'separate work is not touched');
    const correction = db.get('coordinationRequests', wb('builder', 'correction', 'steer')).taskId;
    assert.equal(db.get('tasks', correction).supplementing.runId, 'builder');
    assert.equal(guestTurn(db, run('builder')), guest, 'the lead’s correction is being added to the builder’s turn');
    settleGroupSupplement(db, run('builder'), 'supplement', { id: correction });
    assert.equal(guestTurn(db, run('builder')), guest, 'the correction was added');
    const turn = (id, more) => db.put('runs', { ...common, id, status: 'running', ...more }), started = (id, requestId) => { const request = calls.reconcile(requestId); return turn(id, { requestId, taskId: request.taskId, sourceMessageId: request.sourceMessageId }); };
    wb('helper', 'given', 'direct');
    assert.equal(guestTurn(db, started('moved', reassignRequest(db, calls, 'p', 'given', 'builder').id)), guest, 'a call moved to another role');
    db.put('roomMessages', { ...common, id: 'm-back', sender: 'system', kind: 'task_return', text: 'x', source: { kind: 'task_return', runId: 'builder' } });
    assert.equal(guestTurn(db, turn('back', { sourceMessageId: 'm-back' })), guest, 'a task handed back to its owner');
    db.put('sessionBatches', { ...common, id: 'batch', messageIds: ['m-lead', 'm-extra'] });
    assert.equal(guestTurn(db, turn('batched', { sourceMessageId: 'm-lead', collaborationBatchId: 'batch' })), guest, 'one of several messages answered together');
    assert.equal(guestTurn(db, turn('quoting', { sourceMessageId: 'm-builder', sourceRunId: 'lead' })), false, 'the owner quotes that turn');
    db.close();
  }
});

test('Home and wb plugin together: the owner adds it in Settings, a role uses it, a guest reaches neither', { timeout: 60000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-plugins-home-')), db = new Store(join(dir, 'home.sqlite')), mcp = await server(t), key = 'worker-key'; let home;
  const until = async done => { for (const end = Date.now() + 15000; !await done(); await new Promise(r => setTimeout(r, 25))) if (Date.now() > end) throw new Error('timed out'); };
  t.after(async () => { if (home && home.exitCode === null) { home.kill('SIGTERM'); await until(() => home.exitCode !== null || home.signalCode !== null); } rmSync(dir, { recursive: true, force: true }); });
  db.put('projects', { id: 'p', name: 'Demo' }); db.close();
  const socket = createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const { port } = socket.address(); await new Promise(r => socket.close(r));
  home = spawn(process.execPath, ['src/home.mjs'], { cwd: root, env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, WORKER_TOKEN: key, LANG: 'en' }, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`; await until(() => fetch(`${url}/healthz`).then(r => r.ok, () => false));
  const page = async (method, path, json, headers = {}) => { const response = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(json ? { body: JSON.stringify(json) } : {}) }); return { status: response.status, body: await response.json() }; };
  const added = await page('POST', '/api/plugins', { config: mcp.config() });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal((await page('GET', '/api/plugins')).body.items[0].name, 'library');
  assert.doesNotMatch(JSON.stringify([added.body, (await page('GET', '/api/plugins')).body, (await page('GET', '/api/state')).body]), /test-token-value/);
  for (const [method, path] of [['GET', '/api/plugins'], ['POST', '/api/plugins'], ['PUT', `/api/plugins/${added.body.id}`], ['DELETE', `/api/plugins/${added.body.id}`], ['POST', `/api/plugins/${added.body.id}/check`]])
    assert.equal((await page(method, path, method === 'GET' ? null : {}, { 'x-workbench-guest': '1' })).status, 403, `${method} ${path}`);
  // Turns that are under way: put in while Home runs, since a restart waits for their Worker first.
  const live = new Store(join(dir, 'home.sqlite'));
  live.put('roomMessages', { id: 'mine', projectId: 'p', sender: 'human', text: 'x', createdAt: new Date().toISOString() });
  live.put('roomMessages', { id: 'theirs', projectId: 'p', sender: 'human', guest: true, text: 'x', createdAt: new Date().toISOString() });
  for (const [id, sourceMessageId] of [['own', 'mine'], ['asked', 'theirs']]) live.put('runs', { id, projectId: 'p', nodeId: 'w', status: 'running', sourceMessageId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  live.close();
  const wb = (run, ...args) => new Promise(resolve => { const child = spawn(process.execPath, [join(root, 'src', 'wb-cli.mjs'), ...args], { env: { PATH: process.env.PATH, LANG: 'en', WB_HOME: url, WB_TOKEN: key, WB_RUN_ID: run } });
    let stdout = '', stderr = ''; child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; }); child.on('close', status => resolve({ status, stdout, stderr })); });
  const usage = await wb('own', 'plugin', 'library');
  assert.equal(usage.status, 0, usage.stderr); assert.match(usage.stdout, /- search {2}Find files/);
  const found = await wb('own', 'plugin', 'library', 'search', '{"query":"boat"}');
  assert.deepEqual([found.status, found.stdout], [0, 'found boat\n[image/png content not shown]\n'], found.stderr);
  assert.equal((await wb('own', 'plugin', 'library', 'search', '{"query":"fail"}')).status, 1);
  assert.match((await wb('own', 'plugin', 'library', 'search', 'boat')).stderr, /Usage: wb plugin library TOOL/);
  const before = mcp.seen.length, denied = await wb('asked', 'plugin', 'library', 'search', '{"query":"boat"}');
  assert.equal(denied.status, 1); assert.match(denied.stderr, /Only the owner can use plugins/);
  assert.match((await wb('asked', 'plugin')).stderr, /Only the owner can use plugins/);
  assert.equal(mcp.seen.length, before, 'nothing reached the plugin');
  assert.doesNotMatch((await wb('own', 'help')).stdout, /plugin/, 'the general help does not grow');
});
