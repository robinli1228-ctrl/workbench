// Files the assistant sends to the user's WeChat: the device encrypts and uploads them itself, Home follows and sends the
// message. A local server stands in for WeChat's store; nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createDecipheriv, createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';
import { openDeviceFile } from '../src/device-read.mjs';
import { sniffMedia } from '../src/media-files.mjs';
import { WechatUploads, cipherSize, shownAs } from '../src/wechat-media.mjs';
import { WechatChannel } from '../src/wechat-channel.mjs';
import { AssistantFiles } from '../src/assistant-files.mjs';
import { ASSISTANT_PROJECT_ID, FILE_NOTICE, fileLines } from '../src/assistant-matters.mjs';
import { createDeviceOperations } from '../src/device-operations-home.mjs';

const KEY = '00112233445566778899aabbccddeeff', PLACE = 'https://novac2c.cdn.weixin.qq.com/c2c/upload?encrypted_query_param=p&filekey=f';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(700000, 7)]), pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => { for (let i = 0; i < 600; i++) { const value = await check(); if (value) return value; await pause(5); } throw new Error('timed out'); };
const plain = (bytes, key = KEY) => { const d = createDecipheriv('aes-128-ecb', Buffer.from(key, 'hex'), null); return Buffer.concat([d.update(bytes), d.final()]); };

/** WeChat's store: `answers` holds [status, headers] per request, the last one repeats; `hold` keeps it from answering. */
async function store(t, answers = [[200, { 'x-encrypted-param': 'stored-1' }]], { hold = null } = {}) {
  const got = [], server = createServer(async (req, res) => {
    const parts = []; try { for await (const part of req) parts.push(part); } catch { return; }
    got.push({ headers: req.headers, url: req.url, body: Buffer.concat(parts) }); await hold;
    const [status, headers = {}] = answers.length > 1 ? answers.shift() : answers[0]; res.writeHead(status, headers); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
  // The address is WeChat's; only the connection goes to the stand-in.
  return { got, fetch: (url, init) => { const at = new URL(url); return fetch(`http://127.0.0.1:${server.address().port}${at.pathname}${at.search}`, init); } };
}
async function folder(t) { const dir = await realpath(await mkdtemp(join(tmpdir(), 'wb-send-'))); t.after(() => rm(dir, { recursive: true, force: true })); return { dir, scope: { all: false, roots: [dir], base: dir } }; }
/** Follows one job the way Home does. */
async function run(uploads, input, place = { url: PLACE, key: KEY }) {
  const id = randomUUID(); let now = await uploads.handle({ id, step: 'prepare', ...input });
  while (!['ready', 'failed'].includes(now.state)) now = await uploads.handle({ id, step: 'status', seen: now.state });
  if (now.state === 'ready' && place) { const ready = now; now = await uploads.handle({ id, step: 'upload', ...place }); while (!['done', 'failed'].includes(now.state)) now = await uploads.handle({ id, step: 'status', seen: now.state }); now.ready = ready; }
  await uploads.handle({ id, step: 'drop' }); return now;
}

test('a file goes to the store encrypted and with its length, and is named by the store', async t => {
  const { dir, scope } = await folder(t), wx = await store(t), uploads = new WechatUploads({ open: openDeviceFile, fetch: wx.fetch });
  for (const [name, bytes, as] of [['a.jpg', JPEG, 'image'], ['empty.txt', Buffer.alloc(0), 'file'], ['b.bin', Buffer.alloc(32, 1), 'file'], ['c.txt', Buffer.from('short'), 'file']]) {
    await writeFile(join(dir, name), bytes); wx.got.length = 0;
    const done = await run(uploads, { scope, path: name });
    assert.deepEqual([done.state, done.param, done.ready.as, done.ready.name, done.ready.size, done.ready.path], ['done', 'stored-1', as, name, bytes.length, join(dir, name)]);
    assert.equal(done.ready.md5, createHash('md5').update(bytes).digest('hex'));
    assert.equal(wx.got.length, 1); const [{ headers, body, url }] = wx.got;
    assert.deepEqual([headers['content-length'], headers['transfer-encoding'], body.length], [String(cipherSize(bytes.length)), undefined, cipherSize(bytes.length)], 'WeChat takes no chunked upload');
    assert.equal(url, '/c2c/upload?encrypted_query_param=p&filekey=f'); assert.ok(plain(body).equals(bytes));
  }
  assert.equal(uploads.jobs.size, 0); assert.equal(uploads.sweep, null);
});

test('what WeChat shows is told by the content: an iPhone picture and a Matroska video go as files', () => {
  const box = brand => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(12)]), as = (head, name) => shownAs(sniffMedia(head, name));
  assert.deepEqual([as(box('isom'), 'a.mp4'), as(box('qt  '), 'a.mov'), as(box('heic'), 'a.heic'), as(box('mif1'), 'a.HEIC'), as(box('crx '), 'a.CR3'), as(box('M4A '), 'a.m4a')], ['video', 'video', 'file', 'file', 'file', 'file']);
  assert.deepEqual([as(Buffer.from('1a45dfa3', 'hex'), 'a.mkv'), as(Buffer.from('%PDF-1.7'), 'a.pdf'), as(Buffer.from('GIF89a'), 'a.gif'), as(Buffer.alloc(0), 'a')], ['file', 'file', 'image', 'file']);
  assert.deepEqual(sniffMedia(box('avif'), 'a.avif'), { mime: 'image/avif', kind: 'image' });
});

test('a server error or an answer without a name is tried again, a refusal is final and says why', async t => {
  const { dir, scope } = await folder(t); await writeFile(join(dir, 'a.jpg'), JPEG);
  const flaky = await store(t, [[500], [200], [200, { 'x-encrypted-param': 'third' }]]), again = await run(new WechatUploads({ open: openDeviceFile, fetch: flaky.fetch, retryMs: 1 }), { scope, path: 'a.jpg' });
  assert.deepEqual([again.state, again.param, flaky.got.length], ['done', 'third', 3]); assert.ok(flaky.got.every(({ body }) => plain(body).equals(JPEG)), 'each try sends the whole file');
  const strict = await store(t, [[413, { 'x-error-message': 'file too large' }]]), refused = await run(new WechatUploads({ open: openDeviceFile, fetch: strict.fetch, retryMs: 1 }), { scope, path: 'a.jpg' });
  assert.deepEqual([refused.state, refused.error, strict.got.length], ['failed', 'HTTP 413 file too large', 1]);
  const down = new WechatUploads({ open: openDeviceFile, fetch: async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }); }, retryMs: 1 });
  assert.equal((await run(down, { scope, path: 'a.jpg' })).error, 'ECONNRESET');
});

test('the device sends only to WeChat, only files in reach, and never a credential', async t => {
  const { dir, scope } = await folder(t), other = await folder(t), wx = await store(t), uploads = new WechatUploads({ open: openDeviceFile, fetch: wx.fetch });
  await writeFile(join(dir, 'a.jpg'), JPEG); await writeFile(join(dir, '.env'), 'KEY=xxxxx'); await writeFile(join(other.dir, 'b.txt'), 'x'); await symlink(join(other.dir, 'b.txt'), join(dir, 'link.txt'));
  for (const place of [{ url: 'https://xxxxx.example/c2c/upload', key: KEY }, { url: 'http://novac2c.cdn.weixin.qq.com/x', key: KEY }, { url: PLACE, key: 'short' }]) assert.deepEqual((await run(uploads, { scope, path: 'a.jpg' }, place)).error, 'invalid address');
  for (const [path, why] of [['.env', 'secret_path'], ['link.txt', 'outside_allowed_folders'], [join(other.dir, 'b.txt'), 'outside_allowed_folders'], ['gone.mp4', 'not_found'], ['.', 'not_a_file']]) assert.equal((await run(uploads, { scope, path })).error, `device_read: ${why}`);
  await assert.rejects(uploads.handle({ id: 'x', step: 'prepare' }), /invalid_request/);
  assert.deepEqual(await uploads.handle({ id: randomUUID(), step: 'status' }), { state: 'unknown' });
  assert.equal(wx.got.length, 0); assert.equal(uploads.jobs.size, 0);
});

test('a growing log goes as it was; a file rewritten meanwhile does not go', async t => {
  const { dir, scope } = await folder(t), wx = await store(t), uploads = new WechatUploads({ open: openDeviceFile, fetch: wx.fetch, retryMs: 1 }), path = join(dir, 'app.log');
  const between = async change => {
    await writeFile(path, 'first\n'); const id = randomUUID(); let now = await uploads.handle({ id, step: 'prepare', scope, path });
    while (now.state !== 'ready') now = await uploads.handle({ id, step: 'status', seen: now.state });
    await change(); now = await uploads.handle({ id, step: 'upload', url: PLACE, key: KEY }); while (!['done', 'failed'].includes(now.state)) now = await uploads.handle({ id, step: 'status', seen: now.state });
    await uploads.handle({ id, step: 'drop' }); return now;
  };
  assert.equal((await between(() => appendFile(path, 'second\n'))).state, 'done'); assert.equal(plain(wx.got[0].body).toString(), 'first\n');
  const changed = await between(() => writeFile(path, 'FIRST\n')); assert.deepEqual([changed.state, changed.error], ['failed', 'changed_while_reading']);
});

test('a try cut off partway is followed by one with the whole file', async t => {
  const { dir, scope } = await folder(t), bytes = Buffer.alloc(9e6, 5); await writeFile(join(dir, 'a.bin'), bytes);
  for (const cut of ['reset', 'refused early', 'stalled']) {
    let tries = 0, whole = null; const server = createServer(async (req, res) => {
      if (++tries > 1) { const parts = []; for await (const part of req) parts.push(part); whole = Buffer.concat(parts); res.writeHead(200, { 'x-encrypted-param': 'second' }); return res.end(); }
      if (cut === 'stalled') return req.pause(); let taken = 0;
      req.on('error', () => {}); req.on('data', part => { taken += part.length; if (taken < 1e6) return; if (cut === 'reset') req.socket.destroy(); else if (!res.headersSent) { res.writeHead(500, { connection: 'close' }); res.end(); req.pause(); } });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const uploads = new WechatUploads({ open: openDeviceFile, sendMs: 400, retryMs: 1, fetch: (url, init) => fetch(`http://127.0.0.1:${server.address().port}/`, init) }), done = await run(uploads, { scope, path: 'a.bin' });
    server.closeAllConnections(); server.close(); assert.deepEqual([cut, done.state, done.param, tries], [cut, 'done', 'second', 2]); assert.ok(plain(whole).equals(bytes), cut);
  }
});

test('a file that does not open, or gives no first byte, is given up and closed when it opens after all', async () => {
  let late; const closed = [], handle = { close: async () => { closed.push(1); }, read: () => new Promise(() => {}) };
  const away = await run(new WechatUploads({ open: () => new Promise(resolve => { late = resolve; }), openMs: 30, holdMs: 5 }), {}); assert.deepEqual([away.state, away.error], ['failed', 'stalled']);
  late({ handle, target: '/a', info: { size: 1 } }); await until(() => closed.length === 1);
  const cloud = await run(new WechatUploads({ open: async () => ({ handle, target: '/a', info: { size: 1 } }), firstMs: 30, holdMs: 5 }), {}); assert.equal(cloud.error, 'stalled'); assert.equal(closed.length, 2);
});

test('an upload that no longer moves is given up; a dropped one ends', async t => {
  const { dir, scope } = await folder(t); await writeFile(join(dir, 'a.jpg'), JPEG);
  const never = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const stuck = await run(new WechatUploads({ open: openDeviceFile, fetch: never, sendMs: 30, retryMs: 1 }), { scope, path: 'a.jpg' }); assert.deepEqual([stuck.state, stuck.error], ['failed', 'stalled']);
  let ended = null; const uploads = new WechatUploads({ open: openDeviceFile, fetch: (url, init) => never(url, init).catch(error => { ended = error.message; throw error; }) }), id = randomUUID();
  let now = await uploads.handle({ id, step: 'prepare', scope, path: 'a.jpg' }); while (now.state !== 'ready') now = await uploads.handle({ id, step: 'status', seen: now.state });
  await uploads.handle({ id, step: 'upload', url: PLACE, key: KEY }); assert.deepEqual(await uploads.handle({ id, step: 'drop' }), { state: 'dropped' });
  await until(() => ended === 'stopped'); assert.deepEqual(await uploads.handle({ id, step: 'status' }), { state: 'unknown' });
});

// --- Home ----------------------------------------------------------------------------------------------------------------
const ME = 'user@im.wechat', BASE = 'https://ilinkai.weixin.qq.com';
async function channelWith(answers) {
  const calls = [], account = { token: 'bot-secret', userId: ME, baseUrl: BASE, cursor: '', contextToken: 'ctx-1', boundAt: 'T1', received: [], sent: [] }, files = new Map([['wechat', account]]);
  const channel = new WechatChannel({ store: { get: async id => files.get(id), set: async (id, value) => { files.set(id, structuredClone(value)); }, remove: async id => { files.delete(id); } }, log: { error() {} },
    fetch: async (url, init) => {
      const path = new URL(url).pathname.replace('/ilink/bot/', ''), body = JSON.parse(init.body); if (path === 'getupdates') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
      calls.push({ path, body, token: init.headers.authorization }); const answer = answers[path]; return new Response(JSON.stringify(typeof answer === 'function' ? answer(body) : answer || { ret: 0 }), { status: 200 });
    } });
  await channel.start(); return { channel, calls, files, asked: path => calls.filter(call => call.path === path).map(call => call.body) };
}

test('the message names the stored file the way each kind wants it, and counts only with a message ID', async () => {
  let id = 900; const h = await channelWith({ getuploadurl: { upload_param: 'a+b/c=' }, sendmessage: () => ({ ret: 0, message_id: String(++id) }) }), md5 = 'd'.repeat(32), places = [];
  const upload = async place => { places.push(place); return 'stored'; };
  for (const as of ['image', 'video', 'file']) assert.deepEqual(await h.channel.sendFile({ name: 'a b.pdf', size: 100, md5, as }, { ref: `r-${as}`, boundAt: 'T1', upload }), { delivered: true, reason: null });
  const asked = h.asked('getuploadurl'); assert.deepEqual(asked.map(body => body.media_type), [1, 2, 3]);
  assert.deepEqual([asked[0].to_user_id, asked[0].rawsize, asked[0].filesize, asked[0].rawfilemd5, asked[0].no_need_thumb, /^[0-9a-f]{32}$/.test(asked[0].filekey), asked[0].aeskey === places[0].key], [ME, 100, 112, md5, true, true, true]);
  assert.equal(places[0].url, `https://novac2c.cdn.weixin.qq.com/c2c/upload?encrypted_query_param=a%2Bb%2Fc%3D&filekey=${asked[0].filekey}`); assert.deepEqual(Object.keys(places[0]).sort(), ['key', 'url'], 'the device never gets the token');
  const items = h.asked('sendmessage').map(body => body.msg.item_list), media = i => ({ encrypt_query_param: 'stored', aes_key: Buffer.from(places[i].key).toString('base64'), encrypt_type: 1 });
  assert.deepEqual(items, [[{ type: 2, image_item: { media: media(0), mid_size: 112 } }], [{ type: 5, video_item: { media: media(1), video_size: 112 } }], [{ type: 4, file_item: { media: media(2), file_name: 'a b.pdf', len: '100' } }]]);
  assert.equal(h.asked('sendmessage')[0].msg.context_token, 'ctx-1'); assert.deepEqual(h.files.get('wechat').sent.map(item => item.ref), ['r-image', 'r-video', 'r-file'], 'a quote finds the file again');
  h.channel.stop();
});

test('a refusal, a foreign address, a failed upload and an account unbound meanwhile are not deliveries', async () => {
  const send = async (answers, upload = async () => 'stored', boundAt = 'T1') => { const h = await channelWith(answers); try { const result = await h.channel.sendFile({ name: 'a', size: 1, md5: 'x', as: 'file' }, { boundAt, upload: place => upload(place, h) }); assert.equal(result.delivered, false); assert.equal(h.channel.view().lastSend, null, 'a file is not sent again by itself'); return [result.reason, h.asked('sendmessage').length, ...(result.doubt ? ['doubt'] : [])]; } finally { h.channel.stop(); } };
  const place = { upload_full_url: PLACE }, ok = { ret: 0, message_id: '1' };
  assert.deepEqual(await send({ getuploadurl: { ret: -5, errmsg: 'file size exceeds' } }), ['ret=-5 file size exceeds', 0]);
  assert.deepEqual(await send({ getuploadurl: { upload_full_url: 'https://xxxxx.example/u' }, sendmessage: ok }), ['no upload address', 0]);
  await assert.rejects(send({ getuploadurl: place, sendmessage: ok }, async () => { throw new Error('HTTP 413'); }), /HTTP 413/); assert.deepEqual(await send({ getuploadurl: place, sendmessage: ok }, undefined, 'T0'), ['unbound', 0], 'asked for while another account was bound');
  assert.deepEqual(await send({ getuploadurl: place, sendmessage: () => { throw new Error('socket'); } }), ['socket', 1, 'doubt'], 'without an answer it may have arrived');
  assert.deepEqual(await send({ getuploadurl: place, sendmessage: ok }, async (_, h) => { await h.channel.unbind(); return 'stored'; }), ['unbound', 0]);
  assert.deepEqual(await send({ getuploadurl: place, sendmessage: { ret: -2 } }), ['ret=-2', 1]); assert.deepEqual(await send({ getuploadurl: place, sendmessage: { ret: 0 } }), ['no message_id', 1]);
});

/** Home's side with a real device half behind it. */
async function home(t, { answers, options = {}, link = null, result = null, bound = true } = {}) {
  const { dir, scope } = await folder(t), wx = await store(t, answers, options), uploads = new WechatUploads({ open: openDeviceFile, fetch: wx.fetch, retryMs: 1, holdMs: 20 }), db = new Store(':memory:'), said = [], notices = [], sent = [], steps = [];
  t.after(() => db.close?.());
  const channel = { view: () => ({ bound, boundAt: 'T1' }), sendFile: async (file, { ref, boundAt, upload }) => { const param = await upload({ url: PLACE, key: KEY }); sent.push({ ...file, ref, param, boundAt }); return result || { delivered: true, reason: null }; } };
  const rooms = { assistantNotice: ({ id, text, about }) => { assert.equal(about, FILE_NOTICE); notices.push({ id, text }); db.put('roomMessages', { id, text, projectId: 'p', conversationId: 'p', sender: 'agent', createdAt: new Date().toISOString() }); } };
  const query = (target, action, input) => { steps.push(input.step); assert.equal(action, 'device_send'); link?.(input, steps); return uploads.handle(input); };
  const files = new AssistantFiles({ db, rooms, channel, query, say: (text, about) => { assert.equal(about, FILE_NOTICE); said.push(text); }, answerMs: 3000, retryMs: 1, awayMs: 200, ...options.home });
  await writeFile(join(dir, 'a.jpg'), JPEG);
  return { dir, db, files, uploads, wx, said, notices, sent, steps, send: (more = {}, turn = 'run-1') => files.send({ id: turn }, { nodeId: 'pc', device: 'Windows', scope, path: join(dir, 'a.jpg'), ...more }) };
}

test('a file sent within the call stands in the conversation once, and is not sent twice in one turn', async t => {
  const h = await home(t), [first, twin] = await Promise.all([h.send(), h.send()]);
  assert.deepEqual(first, { device: 'Windows', path: join(h.dir, 'a.jpg'), name: 'a.jpg', size: JPEG.length, as: 'image', sent: true }); assert.deepEqual(twin, first);
  assert.equal(h.sent.length, 1); assert.equal(h.sent[0].param, 'stored-1'); assert.equal(h.sent[0].boundAt, 'T1'); assert.equal(h.sent[0].ref, h.notices[0].id); assert.match(h.notices[0].text, /a\.jpg.*KB[^]*Windows/);
  assert.equal((await h.send()).already, true); assert.equal(h.sent.length, 1);
  assert.deepEqual([(await h.send({ as: 'file' })).as, h.sent.length], ['file', 2], 'the original as well'); await h.send({}, 'run-2'); assert.equal(h.sent.length, 3, 'asked again in another turn');
  await writeFile(join(h.dir, 'a.jpg'), Buffer.concat([JPEG, JPEG])); assert.equal((await h.send()).already, undefined, 'a new version under the same name');
  assert.deepEqual([h.said, Boolean(h.db.get('assistantReports', 'files')), h.files.jobs.size], [[], false, 0]); await until(() => !h.uploads.jobs.size);
});

test('a long upload goes on after the call: it arrives without a word, and only a failure is told', async t => {
  let free; const hold = new Promise(resolve => { free = resolve; }), h = await home(t, { options: { hold, home: { answerMs: 60 } } }), early = await h.send();
  assert.deepEqual([early.sending, early.sent, early.size, early.progress], [true, undefined, JPEG.length, '100%']); assert.equal(h.db.get('assistantReports', 'files').items[0].path, join(h.dir, 'a.jpg'));
  const other = h.send({}, 'run-2'); await pause(20); assert.equal(h.steps.filter(step => step === 'prepare').length, 1, 'another turn asking for it meanwhile waits for the same upload');
  free(); assert.equal((await other).sent, true); await until(() => h.notices.length === 1); await until(() => !h.db.get('assistantReports', 'files')); assert.deepEqual(h.said, []);
  let fail; const held = new Promise(resolve => { fail = resolve; }), bad = await home(t, { answers: [[403, { 'x-error-message': 'expired' }]], options: { hold: held, home: { answerMs: 60 } } });
  assert.equal((await bad.send()).sending, true); fail(); await until(() => bad.said.length); assert.match(bad.said[0], /a\.jpg.*Windows.*HTTP 403 expired/s); assert.equal(bad.notices.length, 0);
});

test('what fails within the call is its answer and no message', async t => {
  const h = await home(t, { result: { delivered: false, reason: 'ret=-2' } }); await assert.rejects(h.send(), /ret=-2/); await assert.rejects(h.send({ path: join(h.dir, 'gone.jpg') }), /not_found/);
  assert.deepEqual([h.said, h.notices], [[], []]); await assert.rejects((await home(t, { bound: false })).send());
  const unsure = await home(t, { result: { delivered: false, reason: 'timeout', doubt: true } }); await assert.rejects(unsure.send(), error => /a\.jpg.*Windows.*timeout.*(?:may have arrived)/s.test(error.message));
});

test('a link that drops is waited for, a lost request repeated, a restarted Worker or a long absence ends it', async t => {
  let lost = 0; const h = await home(t, { link: (input, steps) => { if (input.step === 'status' && lost++ < 3 || input.step === 'upload' && steps.filter(step => step === 'upload').length < 3) throw new Error('disconnected'); } });
  assert.equal((await h.send()).sent, true); assert.equal(h.wx.got.length, 1);
  const gone = await home(t, { link: input => { if (input.step === 'upload') gone.uploads.jobs.clear(); } }); await assert.rejects(gone.send(), /Worker/);
  const away = await home(t, { link: input => { if (!['prepare', 'drop'].includes(input.step)) throw new Error('disconnected'); } }); await assert.rejects(away.send(), /disconnected/);
});

test('what a restart of Home cut off is told once', async t => {
  const h = await home(t); h.files.start(); assert.deepEqual(h.said, []);
  h.db.put('assistantReports', { id: 'files', items: [{ id: '1', boundAt: 'T1', device: 'Mac', path: '/v/a.mp4' }, { id: '2', boundAt: 'T1', device: 'PC', path: 'D:\\b.mp4' }] }); h.files.start(); h.files.start(); assert.equal(h.said.length, 1); assert.match(h.said[0], /Mac: \/v\/a\.mp4\nPC: D:\\b\.mp4/);
  // The assistant's next turn is told what it could not know: only what came after its last one.
  const at = n => new Date(Date.UTC(2026, 11, 26, 8, n)).toISOString(), notice = (n, text) => ({ about: FILE_NOTICE, text, createdAt: at(n) });
  const lines = fileLines([notice(1, 'known'), { text: 'chat', createdAt: at(6) }, notice(7, 'x.mp4 did not\nget through')], { finishedAt: at(5) }); assert.match(lines, /x\.mp4 did not \| get through/); assert.doesNotMatch(lines, /known|chat/); assert.equal(fileLines([notice(1, 'known')], { finishedAt: at(5) }), null);
  h.db.put('roomMessages', { id: 'm1', projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, sender: 'agent', text: 'question', createdAt: at(1) }); h.db.put('roomMessages', { id: 'm2', projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, sender: 'agent', about: FILE_NOTICE, text: 'file', createdAt: at(2) });
  const last = options => h.db.latestConversationMessageId(ASSISTANT_PROJECT_ID, ASSISTANT_PROJECT_ID, { visibleOnly: true, ...options }); assert.deepEqual([last(), last({ except: FILE_NOTICE })], ['m2', 'm1']);
});

test('wb device read takes "send" from the assistant only, and needs a Worker that can', async () => {
  const db = new Store(':memory:'), sent = [], ask = (input, sendFile = async file => { sent.push(file); return 'ok'; }) => createDeviceOperations({ db, online: () => true, data: '/xxxxx', query: async () => { throw new Error('not asked'); } })({ action: 'read', device: 'PC', runId: 'r', ...input }, { owner: { deviceAccess: { pc: { read: 'all', write: 'all' } } }, usage: 'USAGE', keys: ['runId'], route: 'read', sendFile });
  db.put('workers', { id: 'pc', name: 'PC', capabilities: { deviceRead: 4, deviceSend: 1 } });
  assert.equal(await ask({ path: '/v/a.mp4', send: true }), 'ok'); await ask({ path: '/v/a.mp4', send: 'file' });
  assert.deepEqual(sent.map(({ slot, scope, ...file }) => [file, scope.all, scope.deny]), [[{ nodeId: 'pc', device: 'PC', path: '/v/a.mp4', as: null }, true, ['/xxxxx']], [{ nodeId: 'pc', device: 'PC', path: '/v/a.mp4', as: 'file' }, true, ['/xxxxx']]]);
  for (const bad of [{ path: '/a', send: 'video' }, { path: '/a', send: false }, { send: true }, { path: '/a', send: true, download: true }, { path: '/a', send: true, tail: 5 }, { action: 'ls', path: '/a', send: true }]) await assert.rejects(ask(bad), /USAGE/, JSON.stringify(bad));
  await assert.rejects(ask({ path: '/a', send: true }, null), error => error.message !== 'USAGE' && error.message !== 'not asked');
  db.put('workers', { id: 'pc', name: 'PC', capabilities: { deviceRead: 4 } }); await assert.rejects(ask({ path: '/a', send: true }), /PC/); assert.equal(sent.length, 2); db.close?.();
});
