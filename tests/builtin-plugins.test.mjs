// Workbench's own plugins (remote access, WeChat, phone notifications, remote desktop): what was in use stays on when the
// switches first appear, one that is off neither runs nor answers, and switching it on again brings no backlog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { BUILTIN_PLUGINS, BuiltinPlugins } from '../src/builtin-plugins.mjs';
import { pluginLines } from '../src/plugins.mjs';
import { WechatChannel } from '../src/wechat-channel.mjs';
import { PushNotifications } from '../src/push-notifications.mjs';
import { AssistantReports } from '../src/assistant-reports.mjs';
import { AssistantFiles } from '../src/assistant-files.mjs';
import { ASSISTANT_PROJECT_ID as A, ASSISTANT_ROLE_ID } from '../src/assistant-matters.mjs';
import { createRemoteAccessSettings } from '../src/remote-access-settings.mjs';
import { writePrivateJson } from '../modules/remote-access/src/private-json.mjs';
import { BUILTIN } from '../public/plugins.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; ;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error('timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
const listen = async http => { await new Promise(resolve => http.listen(0, '127.0.0.1', resolve)); return http.address().port; };

test('what is in use when the switches first appear stays on; afterwards only the switch counts', async () => {
  const db = new Store(':memory:'), logged = [], told = [];
  const features = { wechat: { used: async () => true, switched: on => told.push(on) }, push: { used: () => false }, 'remote-access': { used: () => { throw new Error('unreadable'); } } };
  const builtin = new BuiltinPlugins({ db, features, log: { error: text => logged.push(text) } });
  await builtin.start();
  assert.deepEqual(builtin.list(), [{ id: 'remote-access', enabled: false }, { id: 'wechat', enabled: true }, { id: 'push', enabled: false }, { id: 'remote-desktop', enabled: false }]);
  assert.equal(logged.length, 1); assert.equal(db.get('builtinPlugins', 'remote-access'), null, 'asked again at the next start');
  builtin.set('wechat', false); builtin.set('wechat', false);
  features['remote-access'].used = () => true; await builtin.start();
  assert.deepEqual([builtin.on('wechat'), builtin.on('remote-access'), told], [false, true, [false]]);
  for (const [id, value] of [['other', true], ['push', 'yes']]) assert.throws(() => builtin.set(id, value));
  assert.equal(pluginLines(db), null, 'roles are not told about them'); db.close();
});

test('every built-in plugin has a row, and its cards stand in the Plugins panel', () => {
  assert.deepEqual(Object.keys(BUILTIN), [...BUILTIN_PLUGINS]);
  const html = readFileSync(join(root, 'public/index.html'), 'utf8'), panel = html.slice(html.indexOf('data-settings-panel="plugins"'), html.indexOf('data-settings-panel="memory"'));
  for (const id of [...Object.values(BUILTIN).flatMap(plugin => plugin.cards), '#assistant-wechat-card', '#assistant-tell-card']) assert.match(panel, new RegExp(`id="${id.slice(1)}"[^>]* hidden>`), id);
});

test('WeChat switched off neither listens nor sends and keeps the account; what was written meanwhile is not acted on', async () => {
  const account = { token: 'bot-secret', userId: 'me', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: 'c0', boundAt: '2026-12-01T00:00:00.000Z', received: [], sent: [] };
  const files = new Map([['wechat', structuredClone(account)]]), calls = [], polls = [], messages = []; let on = true, clock = Date.parse('2026-12-30T10:00:00Z');
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.replace('/ilink/bot/', ''); calls.push(path);
    if (path === 'getupdates') return new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }); polls.push(msgs => resolve(new Response(JSON.stringify({ ret: 0, get_updates_buf: 'c1', msgs })))); });
    return new Response(JSON.stringify({ ret: 0, message_id: 'm1' }));
  };
  const channel = new WechatChannel({ store: { get: async id => structuredClone(files.get(id) || null), set: async (id, value) => { files.set(id, structuredClone(value)); }, remove: async id => { files.delete(id); } },
    fetch, now: () => clock, enabled: () => on, onMessage: async message => { messages.push(message.text); }, log: { error: text => assert.fail(text) } });
  await channel.start(); await until(() => polls.length === 1);
  assert.equal(channel.view().bound, true);
  on = false; channel.switched(false);
  await until(() => calls.includes('msg/notifystop'));
  const { ready, off, bound, boundAt, state } = channel.view(); assert.deepEqual([ready, off, bound, boundAt, state], [true, true, false, null, 'off']);
  const before = calls.length;
  assert.deepEqual(await channel.send('hello'), { delivered: false, reason: 'unbound' });
  assert.equal((await channel.sendFile({ name: 'a', size: 1, md5: 'x', as: 'file' }, { boundAt: account.boundAt, upload: () => assert.fail('uploaded') })).delivered, false);
  await assert.rejects(channel.beginLogin());
  assert.equal(calls.length, before, 'nothing was asked of WeChat'); assert.equal(files.get('wechat').token, 'bot-secret');
  clock += 3600000; on = true; channel.switched(true); await until(() => polls.length === 2);
  assert.equal(channel.view().boundAt, account.boundAt);
  const wrote = (id, at, text) => ({ message_id: id, from_user_id: 'me', message_type: 1, create_time_ms: at, item_list: [{ type: 1, text_item: { text } }] });
  polls[1]([wrote('1', clock - 60000, 'while it was off'), wrote('2', clock + 1000, 'now')]);
  await until(() => messages.length); assert.deepEqual(messages, ['now']);
  channel.stop();
  // Off from the start: the saved account is known and stays silent.
  on = false; const count = calls.length; await channel.start(); assert.deepEqual([channel.view().bound, calls.length], [false, count]);
});

/** WeChat behind its switch with the reports and the phone, wired as in home.mjs; `answer(n)` answers the n-th message sent. */
async function wired(answer = () => ({})) {
  const db = new Store(':memory:'), sent = [], phone = [], account = { token: 'bot-secret', userId: 'me', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: 'c0', boundAt: 'T1', received: [], sent: [] };
  db.put('roles', { id: ASSISTANT_ROLE_ID, projectId: A, systemSupervisor: true, platformAssistant: true }); db.put('projects', { id: A, systemConfig: true, assistant: true, name: 'Assistant' });
  db.put('pushNotifications', { id: 'config', url: 'https://relay.example.com/wb-push', topic: 't', send: 's', read: 'r' });
  let reports; const scan = () => { reports.tick(); push.scan(); }, log = { error: text => assert.fail(text) };
  const builtin = new BuiltinPlugins({ db, features: { wechat: { used: () => true, switched: on => channel.switched(on), switching: on => { if (on) scan(); } } } });
  const channel = new WechatChannel({ enabled: () => builtin.on('wechat'), store: { get: async () => account, set: async () => {} }, log, fetch: async (url, init) => {
    if (url.endsWith('/getupdates')) return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    let reply = { upload_full_url: 'https://novac2c.cdn.weixin.qq.com/up' };
    if (url.endsWith('/sendmessage')) { sent.push(JSON.parse(init.body).msg.item_list[0].text_item?.text || 'file'); reply = await answer(sent.length) || {}; }
    return new Response(JSON.stringify({ ret: 0, message_id: `m${sent.length}`, ...reply }));
  } });
  const push = new PushNotifications({ db, covers: item => reports.covers(item), log, fetch: async (url, init) => { phone.push(JSON.parse(init.body).message); return { ok: true, status: 200 }; } });
  const rooms = { assistantNotice: ({ id, text }) => db.put('roomMessages', { id, projectId: A, conversationId: A, taskIds: [], sender: 'agent', text, createdAt: new Date().toISOString() }) };
  reports = new AssistantReports({ db, rooms, channel, online: () => false, notify: item => push.notify(item), log });
  await builtin.start(); await channel.start(); scan(); await reports.sending; let count = 0;
  return { db, sent, phone, builtin, channel, reports, rooms, scan, pass: async () => { scan(); await reports.sending; }, flip: on => builtin.set('wechat', on), close() { channel.stop(); db.close(); },
    /** The reply of a turn one of the assistant's timers started. */
    timer: text => { const id = `t${++count}`; db.put('roomMessages', { id, projectId: A, conversationId: A, sender: 'human', scheduledJobId: 'job', taskIds: [], text: 'look', createdAt: new Date().toISOString() });
      db.put('runs', { id: `run-${id}`, projectId: A, sourceMessageId: id, status: 'succeeded', result: text }); db.put('roomMessages', { id: `result-run-${id}`, runId: `run-${id}`, projectId: A, conversationId: A, taskIds: [], sender: 'agent', text, createdAt: new Date().toISOString() }); } };
}

test('switching WeChat off ends what is being sent, even if it is on again at once, and the phone gets the rest', async () => {
  for (const again of [false, true]) {
    let first; const e = await wired(n => n === 1 ? new Promise(resolve => { first = resolve; }) : {});
    const long = e.channel.send('x'.repeat(7200)); await until(() => first);
    e.flip(false); if (again) e.flip(true); first();
    const { delivered, reason } = await long; assert.equal(delivered, false); assert.match(reason, /switched off/); assert.equal(e.sent.length, 1, 'no further part'); assert.equal(e.channel.view().lastSend, null);
    e.close();
  }
  // Two messages of the assistant: the first is on its way, the second waits behind it.
  for (const [again, arrives] of [[false, true], [true, true], [true, false]]) {
    let first; const e = await wired(n => n === 1 ? new Promise(resolve => { first = resolve; }) : {});
    const one = e.reports.tellUser({ id: 'a' }, arrives ? 'one' : 'x'.repeat(7200)); await until(() => first); const two = e.reports.tellUser({ id: 'a' }, 'two'); await until(() => e.db.get('assistantReports', 'state').outbox.length === 2);
    e.flip(false); if (again) e.flip(true); else e.scan(); first();
    assert.equal((await one).sent, arrives); const { sent, note } = await two; assert.equal(sent, false); assert.match(note, /switched off/);
    await e.pass(); assert.equal(e.sent.length, 1); assert.deepEqual(e.phone.map(text => text[0]).sort(), arrives ? ['t'] : ['t', 'x'], 'once each');
    assert.deepEqual(e.db.get('assistantReports', 'state').outbox, [], 'nothing comes again later');
    if (!again) { e.flip(true); await e.pass(); }
    // The same words once more in that turn: not sent twice, and only what arrived counts as sent. Another turn sends them anew.
    const words = arrives ? 'one' : 'x'.repeat(7200), once = await e.reports.tellUser({ id: 'a' }, words); assert.equal(once.sent, arrives); if (!arrives) assert.match(once.note, /switched off/);
    assert.equal((await e.reports.tellUser({ id: 'a' }, 'two')).sent, false); assert.equal(e.sent.length, 1);
    assert.deepEqual(await e.reports.tellUser({ id: 'b' }, words), { sent: true }); assert.equal(e.sent.length, arrives ? 2 : 4); assert.equal((await e.reports.tellUser({ id: 'b' }, words)).sent, true); assert.equal(e.sent.length, arrives ? 2 : 4); e.close();
  }
});

test('a file for WeChat from before a switch is not sent after it', async () => {
  for (const phase of ['prepare', 'upload']) {
    const e = await wired(), steps = []; let go;
    const files = new AssistantFiles({ db: e.db, rooms: e.rooms, channel: e.channel, say() {}, change() {}, retryMs: 1, query: async (target, action, { step }) => {
      steps.push(step); if (step === phase) await new Promise(resolve => { go = resolve; });
      return step === 'prepare' ? { state: 'ready', path: '/v/a.pdf', name: 'a.pdf', size: 3, md5: 'a'.repeat(32), as: 'file' } : { state: 'done', param: 'stored' }; } });
    const send = () => files.send({ id: 'r' }, { nodeId: 'n', device: 'PC', scope: {}, path: '/v/a.pdf' }), old = send(); old.catch(() => {}); await until(() => go);
    e.flip(false); e.flip(true); const release = go; go = null; const next = send(); release(); await assert.rejects(old, /switched off/); assert.equal(e.sent.length, 0);
    // Asked for again, it is a job of its own.
    await until(() => go); go();
    assert.equal((await next).sent, true); assert.deepEqual(e.sent, ['file']); e.close();
  }
});

test('what the assistant says while WeChat is off goes to the phone, however soon it is on again', async () => {
  for (const scanned of [false, true]) {
    const e = await wired(); e.timer('before'); await e.pass(); assert.deepEqual([e.sent, e.phone], [['before'], []]);
    e.flip(false); e.timer('while off'); e.timer('Nothing to tell'); if (scanned) e.scan(); e.flip(true); await e.pass();
    assert.deepEqual([e.sent, e.phone], [['before'], ['while off']]);
    e.timer('after'); await e.pass(); assert.deepEqual([e.sent, e.phone], [['before', 'after'], ['while off']]); e.close();
  }
});

test('phone notifications switched off send nothing, and what happened meanwhile is not sent afterwards', async () => {
  const db = new Store(':memory:'), sent = [], retries = []; let on = true, ok = true;
  db.put('projects', { id: 'p', name: 'Demo' });
  const push = new PushNotifications({ db, enabled: () => on, schedule: run => { retries.push(run); }, log: { error() {} },
    fetch: async (url, init) => { sent.push(JSON.parse(init.body).message); return { ok, status: ok ? 200 : 503 }; } });
  push.configure({ code: `wbpush:${Buffer.from(JSON.stringify({ url: 'https://relay.example.com/wb-push', topic: 'wb-0123456789ab', send: `tk_${'a'.repeat(29)}`, read: `tk_${'b'.repeat(29)}` })).toString('base64url')}` });
  const reply = (id, text) => db.put('roomMessages', { id: `result-${id}`, runId: id, projectId: 'p', conversationId: 'p', taskIds: [], sender: 'agent', senderName: 'R', text, createdAt: new Date().toISOString() });
  const item = text => ({ kind: 'reply', projectId: 'p', conversationId: 'p', role: 'R', text });
  for (const id of ['a', 'b', 'c']) db.put('runs', { id, projectId: 'p', status: 'succeeded' });
  reply('a', 'first'); push.scan(); assert.equal(push.notify(item('direct')), true); assert.deepEqual(sent.sort(), ['direct', 'first']);
  ok = false; push.notify(item('refused')); await until(() => retries.length); ok = true; sent.pop();
  on = false; push.switched(false); reply('b', 'while off');
  assert.deepEqual([push.scan(), push.notify(item('no')), push.view().configured], [0, false, false]); assert.throws(() => push.subscription());
  on = true; push.switched(true); assert.equal(push.scan(), 0); assert.equal(push.view().configured, true, 'the code was kept');
  retries[0](); assert.equal(sent.length, 2, 'a retry from before is given up');
  reply('c', 'after'); push.scan(); assert.deepEqual(sent.slice(2), ['after']); db.close();
});

test('remote access is switched on the Home computer only, and counts as off once the relay connection is down', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-relay-switch-')), relay = { enabled: true, password: true, broken: false, asked: [], hold: null }; let on = true;
  const admin = createServer((req, res) => {
    const route = req.url.replace('/api/', ''); if (req.method === 'POST') relay.asked.push(route);
    if (relay.broken) { res.writeHead(500); return res.end('{}'); }
    if (route === 'start') relay.enabled = true; if (route === 'stop') relay.enabled = false;
    const answer = JSON.stringify({ ok: true, passwordConfigured: relay.password, tunnel: { enabled: relay.enabled, phase: relay.enabled ? 'connected' : 'stopped' }, items: [] });
    if (route === 'status' && relay.hold) relay.hold(() => res.end(answer)); else res.end(answer);
  });
  const adminPort = await listen(admin), configFile = join(dir, 'config.json'); let settings;
  const home = createServer(async (req, res) => { if (!await settings.handle(req, res, new URL(req.url, 'http://x').pathname)) res.writeHead(404).end(); }), port = await listen(home), origin = `http://127.0.0.1:${port}`;
  t.after(() => { for (const server of [admin, home]) { server.closeAllConnections(); server.close(); } rmSync(dir, { recursive: true, force: true }); });
  settings = createRemoteAccessSettings({ configFile, homeOrigin: origin, plugin: { on: () => on, set: value => { on = value; } } });
  const post = async (route, json, headers = {}) => { const response = await fetch(`${origin}/api/settings/remote-access${route}`, { method: 'POST', headers: { origin, ...headers }, body: JSON.stringify(json) }); return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: await response.json() }; };
  const cookie = (await post('/bootstrap', {})).cookie, flip = enabled => post('/plugin', { enabled }, { cookie });
  // Never set up: it may simply be left out.
  assert.equal(await settings.wasOn(), false); assert.equal((await flip(false)).status, 200); assert.equal(on, false); assert.equal((await flip(true)).status, 200); assert.equal(on, true);
  await writePrivateJson(configFile, { publicOrigin: 'https://relay.example.com', homeUrl: 'http://127.0.0.1:4320', tokenFile: join(dir, 'token'), stateDir: join(dir, 'state'), gatewayPort: 4321, adminPort, ssh: { host: 'relay.example.com', user: 'relay', keyFile: join(dir, 'key') } });
  await writePrivateJson(join(dir, 'state', 'admin.json'), { key: 'admin-key' });
  assert.equal(await settings.wasOn(), false, 'set up but left off'); await writePrivateJson(join(dir, 'state', 'enabled.json'), { enabled: true }); assert.equal(await settings.wasOn(), true);
  assert.equal((await post('/plugin', { enabled: false })).status, 403, 'not without the local proof'); assert.equal(on, true);
  assert.equal((await post('/plugin', { enabled: false }, { cookie, origin: 'https://relay.example.com' })).status, 403);
  relay.broken = true; assert.equal((await flip(false)).status, 503); assert.equal(on, true, 'still on while the relay may be up'); relay.broken = false;
  relay.asked = []; assert.equal((await flip(false)).status, 200); assert.deepEqual([on, relay.enabled, relay.asked], [false, false, ['stop']]);
  await assert.rejects(settings.shares('create', {}), { status: 409 });
  assert.deepEqual(await settings.shares('list'), []); await settings.shares('revoke', { id: 'a' }); assert.equal(relay.asked.at(-1), 'shares/revoke', 'old links can be revoked');
  assert.equal((await settings.status()).tunnel.enabled, false);
  assert.equal((await post('/start', {}, { cookie })).status, 409); assert.equal(relay.enabled, false);
  assert.equal((await flip(true)).status, 200); assert.deepEqual([on, relay.enabled], [true, true]);
  // An answer from before the switch comes in after it: the relay is down and the switch stays off.
  const look = () => fetch(`${origin}/api/settings/remote-access/status`, { headers: { cookie } }).then(response => response.json());
  let late; relay.hold = answer => { late = answer; }; const slow = look(); await until(() => late); relay.hold = null;
  await flip(false); late(); assert.equal((await slow).tunnel.enabled, false); assert.deepEqual([on, relay.enabled], [false, false]);
  // Connected from the service's own page while the switch was off.
  relay.enabled = true; assert.equal((await look()).tunnel.enabled, true); assert.equal(on, true);
  // Without a password there is nothing to start yet; the card is there to set one.
  await flip(false); relay.password = false; relay.asked = []; assert.equal((await flip(true)).status, 200); assert.deepEqual([on, relay.asked], [true, []]);
  assert.equal((await flip('yes')).status, 400);
});

test('Home: what was set up is on after the upgrade, the page switches it, a guest cannot, and the choice survives a restart', { timeout: 60000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-builtin-home-')); let home, url;
  t.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  const stop = async () => { if (home && home.exitCode === null && home.signalCode === null) { home.kill('SIGTERM'); await until(() => home.exitCode !== null || home.signalCode !== null, 15000); } };
  const start = async () => {
    const probe = createServer(), port = await listen(probe); await new Promise(resolve => probe.close(resolve));
    home = spawn(process.execPath, ['src/home.mjs'], { cwd: root, env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, WORKER_TOKEN: 'worker-key', LANG: 'en' }, stdio: 'ignore' });
    url = `http://127.0.0.1:${port}`; await until(() => fetch(`${url}/healthz`).then(r => r.ok, () => false), 15000);
  };
  const page = async (method, path, json, headers = {}) => { const response = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(json ? { body: JSON.stringify(json) } : {}) }); return { status: response.status, body: await response.json() }; };
  const db = new Store(join(dir, 'home.sqlite')); db.put('devices', { id: 'd', name: 'Demo', host: 'xxxxx', desktopUser: 'demo' }); db.close();
  await start();
  const on = async () => (await page('GET', '/api/state')).body.builtinPlugins;
  assert.deepEqual(await on(), ['remote-desktop']);
  assert.equal((await page('PUT', '/api/plugins/builtin/push', { enabled: true })).status, 200); assert.deepEqual(await on(), ['push', 'remote-desktop']);
  assert.equal((await page('PUT', '/api/plugins/builtin/remote-desktop', { enabled: false })).status, 200);
  assert.match((await page('POST', '/api/devices/d/desktop/open', {})).body.error, /switched off/);
  assert.equal((await page('PUT', '/api/plugins/builtin/remote-access', { enabled: true })).status, 403);
  assert.equal((await page('PUT', '/api/plugins/builtin/push', { enabled: false }, { 'x-workbench-guest': '1' })).status, 403);
  assert.notEqual((await page('PUT', '/api/plugins/builtin/other', { enabled: true })).status, 200);
  assert.deepEqual((await page('GET', '/api/plugins')).body.items, [], 'they are not among the MCP servers');
  await stop(); await start(); assert.deepEqual(await on(), ['push']);
});
