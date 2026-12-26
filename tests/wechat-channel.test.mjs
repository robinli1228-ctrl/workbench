// The assistant's WeChat channel: binding by code, the long poll, sending, and what counts as delivered. A stand-in for the
// interface answers here; nothing leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WechatChannel, parseReply, wechatHost, chunks, readMessage } from '../src/wechat-channel.mjs';
import { qrMatrix } from '../src/qr-code.mjs';

const ME = 'user@im.wechat', until = async (check, tries = 400) => { for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('timed out'); };
/** Answers per path in order; the last one repeats. A poll without an answer left waits like a real long poll. */
function harness(answers = {}, options = {}) {
  const files = new Map(options.saved ? [['wechat', structuredClone(options.saved)]] : []), calls = [], messages = [], waits = [], logged = [];
  const store = { get: async id => structuredClone(files.get(id) || null), set: async (id, value) => { files.set(id, structuredClone(value)); }, remove: async id => { files.delete(id); } };
  if (options.set) store.set = (id, value) => options.set(id, value, files);
  const fetch = async (url, init = {}) => {
    const target = new URL(url), path = target.pathname.replace('/ilink/bot/', ''), body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: target.host, path, query: Object.fromEntries(target.searchParams), body, headers: init.headers });
    const list = answers[path], answer = list?.length ? list.shift() : path === 'getupdates' ? null : { ret: 0 };
    if (answer === null) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    if (answer instanceof Error) throw answer;
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status: 200 });
  };
  const channel = new WechatChannel({ store, fetch, version: '0.4.0', log: { error(text) { logged.push(text); } }, wait: async ms => { waits.push(ms); await new Promise(resolve => setImmediate(resolve)); },
    onMessage: async message => { if (options.fail?.(message)) throw new Error('not taken'); messages.push(message); await options.taken?.(message); } });
  return { channel, files, calls, messages, waits, answers, logged };
}
const incoming = (id, text, extra = {}) => ({ message_id: id, from_user_id: ME, message_type: 1, context_token: `ctx-${id}`, create_time_ms: 1766600000000, item_list: [{ type: 1, text_item: { text } }], ...extra });
const saved = extra => ({ token: 'bot-secret', userId: ME, botId: 'b1', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: 'c0', contextToken: 'ctx-0', received: [], sent: [], ...extra });

test('64-bit message IDs survive, also next to text that looks like one', () => {
  const reply = parseReply('{"msgs":[{"message_id": 9223372036854775807,"seq":12,"item_list":[{"text_item":{"text":"say \\"message_id\\": 9223372036854775807, ok"}}]}],"svr_id":-9007199254740993}');
  assert.equal(reply.msgs[0].message_id, '9223372036854775807');
  assert.equal(reply.svr_id, '-9007199254740993');
  assert.equal(reply.msgs[0].seq, 12);
  assert.equal(reply.msgs[0].item_list[0].text_item.text, 'say "message_id": 9223372036854775807, ok');
  assert.deepEqual(parseReply(''), {});
});

test('a token only goes to hosts of the interface itself; long texts are cut at line ends', () => {
  assert.equal(wechatHost('https://ilinkai.weixin.qq.com/x'), 'https://ilinkai.weixin.qq.com');
  assert.equal(wechatHost('sz.weixin.qq.com'), 'https://sz.weixin.qq.com');
  for (const bad of ['https://weixin.qq.com.xxxxx.example', 'http://ilinkai.weixin.qq.com', 'https://u@ilinkai.weixin.qq.com', 'evilweixin.qq.com', '', 'https://ilinkai.weixin.qq.com:8443']) assert.equal(wechatHost(bad), null, bad);
  assert.deepEqual(chunks('aaaa\nbbbb\ncc', 10), ['aaaa\nbbbb', 'cc']);
  assert.deepEqual(chunks('x'.repeat(12), 5), ['xxxxx', 'xxxxx', 'xx']);
  assert.deepEqual(chunks('  '), []);
  assert.equal(chunks('😀😀😀', 3).join(''), '😀😀😀');
});

test('binding: the code is shown, digits are asked for and passed on, a redirect stays on the interface, then it listens', async () => {
  const h = harness({ 'get_bot_qrcode': [{ qrcode: 'k1', qrcode_img_content: 'https://xxxxx.example/scan' }],
    'get_qrcode_status': [{ status: 'wait' }, { status: 'scaned_but_redirect', redirect_host: 'sz.weixin.qq.com' }, { status: 'need_verifycode' }, { status: 'scaned' }, { status: 'confirmed', bot_token: 'bot-secret', ilink_bot_id: 'b1', ilink_user_id: ME, baseurl: 'https://sz.weixin.qq.com' }] });
  const shown = await h.channel.beginLogin();
  assert.match(shown.login.qr, /^<svg /); assert.equal(shown.bound, false);
  await until(() => h.channel.view().login?.state === 'code');
  assert.throws(() => h.channel.enterCode('12ab')); h.channel.enterCode(' 4821 ');
  await until(() => h.channel.view().bound);
  await until(() => h.calls.some(call => call.path === 'getupdates'));
  const status = h.calls.filter(call => call.path === 'get_qrcode_status');
  assert.deepEqual(status.map(call => [call.host.split('.')[0], call.query.verify_code]), [['ilinkai', undefined], ['ilinkai', undefined], ['sz', undefined], ['sz', '4821'], ['sz', undefined]]);
  const poll = h.calls.find(call => call.path === 'getupdates');
  assert.deepEqual([poll.host, poll.headers.authorization, poll.body.base_info.channel_version, poll.body.base_info.bot_agent], ['sz.weixin.qq.com', 'Bearer bot-secret', '2.4.10/AgentWorkbench/0.4.0', 'AgentWorkbench/0.4.0']);
  assert.equal(JSON.stringify(h.channel.view()).includes('secret') || JSON.stringify(h.channel.view()).includes(ME), false);
  h.channel.stop();
});

test('a binding that names another host, or lacks the user, is refused; an expired code is renewed three times', async () => {
  const h = harness({ 'get_bot_qrcode': [{ qrcode: 'k', qrcode_img_content: 'x' }], 'get_qrcode_status': [{ status: 'confirmed', bot_token: 't', ilink_user_id: ME, baseurl: 'https://xxxxx.example' }] });
  await h.channel.beginLogin(); await until(() => h.channel.view().login?.state === 'failed');
  assert.equal(h.files.size, 0);
  const code = () => ({ qrcode: 'k', qrcode_img_content: 'x' }), again = harness({ 'get_bot_qrcode': [code(), code(), code(), code(), code()], 'get_qrcode_status': [1, 2, 3, 4].map(() => ({ status: 'expired' })) });
  await again.channel.beginLogin(); await until(() => again.channel.view().login?.state === 'expired');
  assert.equal(again.calls.filter(call => call.path === 'get_bot_qrcode').length, 4);
});

test('only the bound user counts; each message arrives once, with what it quotes; the cursor waits for a message not taken', async () => {
  let refuse = true;
  const batch = { ret: 0, get_updates_buf: 'c1', msgs: [incoming('1', 'hello'), incoming('2', 'group', { group_id: 'g' }), incoming('3', 'other', { from_user_id: 'x@im.wechat' }), incoming('4', 'bot', { message_type: 2 }), incoming('5', 'A', { item_list: [{ type: 1, text_item: { text: 'A' }, ref_msg: { svr_id: '77' } }] })] };
  const h = harness({ getupdates: [batch, structuredClone(batch)] }, { saved: saved({ sent: [{ id: '77', ref: 'item-4' }] }), fail: message => message.text === 'A' && refuse });
  await h.channel.start();
  await until(() => h.calls.filter(call => call.path === 'getupdates').length >= 2);
  assert.equal(h.calls.filter(call => call.path === 'getupdates')[1].body.get_updates_buf, 'c0');
  refuse = false; await until(() => h.messages.length === 2 || (h.answers.getupdates.push(structuredClone(batch)), h.channel.stop(), h.channel.start(), false), 40);
  await until(() => h.files.get('wechat').cursor === 'c1');
  assert.deepEqual(h.messages.map(message => [message.text, message.ref]), [['hello', null], ['A', 'item-4']]);
  assert.equal(h.files.get('wechat').contextToken, 'ctx-5');
  h.channel.stop();
});

test('delivered means a message ID; the reply token goes along and nothing is sent twice', async () => {
  const h = harness({ sendmessage: ['{"ret":0,"message_id":9223372036854775807}', { ret: 0 }, { ret: -2 }, new Error('socket')] }, { saved: saved() });
  await h.channel.start();
  assert.deepEqual(await h.channel.send('one', { ref: 'item-1' }), { delivered: true, reason: null });
  assert.deepEqual(h.files.get('wechat').sent, [{ id: '9223372036854775807', ref: 'item-1' }]);
  for (const reason of ['no message_id', 'ret=-2', 'socket']) assert.deepEqual(await h.channel.send('two'), { delivered: false, reason });
  const sent = h.calls.filter(call => call.path === 'sendmessage');
  assert.equal(sent.length, 4);
  assert.deepEqual([sent[0].body.msg.to_user_id, sent[0].body.msg.context_token, sent[0].body.msg.item_list[0].text_item.text], [ME, 'ctx-0', 'one']);
  assert.equal(h.channel.view().lastSend.delivered, false);
  h.channel.stop();
  assert.deepEqual(await harness().channel.send('x'), { delivered: false, reason: 'unbound' });
});

test('an ended login rests an hour, failures slow down, and unbinding forgets everything', async () => {
  const h = harness({ getupdates: [{ ret: -14 }, new Error('down'), new Error('down'), new Error('down'), { ret: 0, msgs: [] }] }, { saved: saved() });
  await h.channel.start(); await until(() => h.channel.view().state === 'online');
  assert.deepEqual(h.waits, [3600000, 2000, 2000, 30000, 1000], 'an empty answer that came at once is not asked for again at once');
  await h.channel.unbind();
  assert.deepEqual([h.files.size, h.channel.view().bound, h.channel.view().state], [0, false, 'off']);
});

test('nothing the interface or the disk does ends Home or the poll, and a message sent stays sent', async () => {
  const strange = { ret: 0, get_updates_buf: 'c1', msgs: [null, incoming('1', 'one', { create_time_ms: 'soon' }), incoming('2', 'two', { item_list: [null, { type: 1, text_item: { text: 'two' } }] })] };
  const h = harness({ getupdates: ['null', strange], sendmessage: [{ ret: 0, message_id: 5 }] }, { saved: saved(), set: async () => { throw new Error('disk is full'); } });
  await h.channel.start(); await until(() => h.calls.filter(call => call.path === 'getupdates').length === 3);
  assert.deepEqual(h.messages.map(message => message.text), ['one', 'two']); assert.ok(!Number.isNaN(Date.parse(h.messages[0].at)));
  assert.equal(h.calls.at(-1).body.get_updates_buf, 'c1', 'it goes on from memory');
  assert.deepEqual(await h.channel.send('x'), { delivered: true, reason: null }); assert.ok(h.logged.length);
  h.channel.stop();
  // One message that is never taken is left behind after five tries, also behind others that were.
  const stuck = harness({ getupdates: Array.from({ length: 6 }, () => ({ ret: 0, get_updates_buf: 'c9', msgs: [incoming('1', 'fine'), incoming('2', 'bad'), incoming('3', 'later')] })) }, { saved: saved(), fail: message => message.text === 'bad' });
  await stuck.channel.start(); await until(() => stuck.files.get('wechat').cursor === 'c9');
  assert.deepEqual([stuck.messages.map(message => message.text), stuck.logged.length], [['fine', 'later'], 5]); stuck.channel.stop();
});

test('binding again or unbinding while a message is being taken keeps the old account out of the new one', async () => {
  let release; const held = new Promise(resolve => { release = resolve; });
  const login = { 'get_bot_qrcode': [{ qrcode: 'k', qrcode_img_content: 'x' }], 'get_qrcode_status': [{ status: 'confirmed', bot_token: 'new-secret', ilink_user_id: ME }] };
  const batch = () => ({ ret: 0, get_updates_buf: 'OLD', msgs: [incoming('1', 'slow'), incoming('2', 'after')] });
  const h = harness({ ...login, getupdates: [batch()] }, { saved: saved(), taken: () => held });
  await h.channel.start(); await until(() => h.messages.length === 1); await h.channel.beginLogin(); await until(() => h.files.get('wechat').token === 'new-secret');
  release(); await until(() => h.calls.filter(call => call.path === 'getupdates').length === 2); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([h.files.get('wechat').cursor, h.files.get('wechat').contextToken, h.files.get('wechat').received, h.messages.length], ['', null, [], 1]);
  assert.equal(h.calls.filter(call => call.path === 'getupdates')[1].body.get_updates_buf, ''); h.channel.stop();
  const gone = harness({ getupdates: [batch()] }, { saved: saved(), taken: () => gone.channel.unbind() });
  await gone.channel.start(); await until(() => gone.files.size === 0); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([gone.messages.length, gone.files.size, gone.channel.view().bound], [1, 0, false]);
});

test('unbinding while a new binding is being written leaves nothing bound', async () => {
  let release; const login = { 'get_bot_qrcode': [{ qrcode: 'k', qrcode_img_content: 'x' }], 'get_qrcode_status': [{ status: 'confirmed', bot_token: 'new-secret', ilink_user_id: ME }] };
  const h = harness(login, { set: async (id, value, files) => { await new Promise(resolve => { release = resolve; }); files.set(id, value); } });
  await h.channel.beginLogin(); await until(() => release); const unbound = h.channel.unbind(); release(); await unbound; await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([h.channel.view().bound, h.files.size], [false, 0]); h.channel.stop();
});

test('while the code is shown the state is asked once a second; scanning an account that is bound wakes a resting connection', async () => {
  const h = harness({ 'get_bot_qrcode': [{ qrcode: 'k', qrcode_img_content: 'x' }], 'get_qrcode_status': [{ status: 'scaned' }, { status: 'scaned_but_redirect' }, { status: 'scaned' }, { status: 'binded_redirect' }], getupdates: [{ ret: -14 }, null, { ret: 0, msgs: [] }] }, { saved: saved() });
  h.channel.wait = async (ms, signal) => { h.waits.push(ms); if (ms > 60000) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); };
  await h.channel.start(); await until(() => h.channel.view().state === 'expired'); await h.channel.beginLogin(); await until(() => !h.channel.view().login);
  assert.deepEqual(h.waits, [3600000, 1000, 1000, 1000]); await until(() => h.calls.filter(call => call.path === 'getupdates').length === 2); assert.notEqual(h.channel.view().state, 'expired');
  h.channel.stop();
});

test('a voice message counts by its transcript; pictures are kept as media', () => {
  const read = readMessage(incoming('9', '', { item_list: [{ type: 3, voice_item: { text: 'how is it going' } }, { type: 2, image_item: { aeskey: 'k' } }] }));
  assert.deepEqual([read.text, read.voice, read.media.length], ['how is it going', true, 1]);
});

test('the code to scan has the size its text needs and the three corner marks', () => {
  const grid = qrMatrix('https://xxxxx.example/scan?code=1'), n = grid.length;
  assert.equal((n - 17) % 4, 0);
  for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) assert.deepEqual(grid.slice(r, r + 7).map(row => row.slice(c, c + 7).join('')), ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']);
  assert.throws(() => qrMatrix('x'.repeat(3000)));
});
