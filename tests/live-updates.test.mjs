// The page's live connection to Home: it carries the access token in a header (EventSource cannot, so token pages used to re-read
// every ten seconds), comes back within about a second after a drop, and leaves connections free when many tabs are open.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHiddenTurn, createLiveUpdates, eventParser, RETRY_DELAYS } from '../public/live-updates.js';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, what, limit = 8000) { const end = Date.now() + limit; while (Date.now() < end) { if (fn()) return; await pause(10); } throw Error(`timed out: ${what}`); }

test('stream text is put back together however the network cut it', () => {
  const text = 'event: change\ndata: {}\n\n: keepalive\n\nevent: run-output\r\ndata: {"runs":[{"runId":"r","seq":3}]}\r\n\r\ndata: one\ndata: two\n\n';
  const expected = [{ event: 'change', data: '{}' }, { event: 'run-output', data: '{"runs":[{"runId":"r","seq":3}]}' }, { event: 'message', data: 'one\ntwo' }];
  for (let size = 1; size <= text.length; size++) {
    const seen = [], feed = eventParser(event => seen.push(event));
    for (let i = 0; i < text.length; i += size) feed(text.slice(i, i + size));
    assert.deepEqual(seen, expected, `pieces of ${size}`);
  }
});

/** A small Home: accepts one token, keeps every open stream, and can be told to refuse. */
async function home(t) {
  const state = { streams: new Set(), asked: [], refuse: false };
  const server = http.createServer((req, res) => {
    state.asked.push({ at: Date.now(), authorization: req.headers.authorization || null, url: req.url });
    if (state.refuse || req.headers.authorization !== 'Bearer good') { res.writeHead(401); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('event: change\ndata: {}\n\n');
    state.streams.add(res); res.on('close', () => state.streams.delete(res));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { state, url: `http://127.0.0.1:${server.address().port}/api/events` };
}

test('a page with a token is told about changes at once, and the token stays out of the URL', async t => {
  const { state, url } = await home(t), events = []; let opened = 0;
  const live = createLiveUpdates({ url, token: () => 'good', onOpen: () => opened++, onEvent: event => events.push({ ...event, at: Date.now() }) });
  t.after(() => live.stop());
  live.start(); live.start();
  await until(() => events.length === 1, 'the first change');
  assert.equal(live.connected(), true); assert.equal(opened, 1); assert.equal(state.asked.length, 1, 'starting twice opens one stream');
  assert.equal(state.asked[0].url, '/api/events');
  const sent = Date.now(); for (const res of state.streams) res.write('event: run-output\ndata: {"runs":[]}\n\n');
  await until(() => events.length === 2, 'the next event'); assert.ok(events[1].at - sent < 500);
  live.stop(); await until(() => !state.streams.size, 'the stream closing'); assert.equal(live.connected(), false);
  await pause(1200); assert.equal(state.asked.length, 1, 'a stopped page does not come back');
});

test('a dropped stream comes back after a second, and at once when the page or network returns', async t => {
  const { state, url } = await home(t), downs = [];
  const live = createLiveUpdates({ url, token: () => 'good', onDown: failures => downs.push(failures) });
  t.after(() => live.stop()); live.start(); await until(() => live.connected(), 'the first stream');
  let dropped = Date.now(); for (const res of state.streams) res.destroy();
  await until(() => downs.length === 1, 'noticing'); await until(() => live.connected(), 'the second stream');
  const waited = state.asked[1].at - dropped; assert.ok(waited >= 900 && waited < 2000, `about one second, got ${waited} ms`);
  dropped = Date.now(); for (const res of state.streams) res.destroy();
  await until(() => downs.length === 2, 'noticing again'); live.wake();
  await until(() => live.connected(), 'the third stream'); assert.ok(state.asked[2].at - dropped < 500, 'no waiting');
  live.wake(); await pause(100); assert.equal(state.asked.length, 3, 'a healthy stream is left alone');
});

test('streams that end at once back off, and a refusal waits longest until the token changes', async t => {
  const { state, url } = await home(t); let token = 'bad'; const downs = [];
  const live = createLiveUpdates({ url, token: () => token, onDown: failures => downs.push(failures) });
  t.after(() => live.stop()); live.start(); await until(() => downs.length === 1, 'the refusal');
  await pause(1300); assert.equal(state.asked.length, 1, 'not asked again after a second');
  token = 'good'; live.stop(); live.start(); await until(() => live.connected(), 'the stream with the new token');
  for (const expected of [1, 2]) { for (const res of state.streams) res.destroy(); await until(() => downs.at(-1) === expected && downs.length === expected + 1, `failure ${expected}`); if (expected === 1) await until(() => live.connected(), 'coming back'); }
  const before = state.asked.length; await pause(1300); assert.equal(state.asked.length, before, 'the second quick end waits two seconds');
  assert.deepEqual([...RETRY_DELAYS], [1000, 2000, 5000, 15000]);
});

test('a stream that went silent is replaced, although its socket still looks open', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const calls = []; let down = 0;
  const live = createLiveUpdates({ onDown: () => down++, request: async (_, { signal }) => { calls.push(1); return new Response(new ReadableStream({ start(controller) { signal.addEventListener('abort', () => controller.error(new Error('aborted'))); } }), { status: 200 }); } });
  live.start(); await new Promise(setImmediate); assert.equal(live.connected(), true);
  t.mock.timers.tick(35000); await new Promise(setImmediate); assert.equal(down, 0, 'two missed comments are not enough');
  t.mock.timers.tick(10000); await new Promise(setImmediate); await new Promise(setImmediate); assert.equal(down, 1);
  live.wake(); await new Promise(setImmediate); assert.equal(calls.length, 2); live.stop();
});

/** Web Locks for two pages of one browser: one holder, the others queue in order, a signal leaves the queue. */
function browserLocks() {
  const queue = []; let held = false;
  const next = async () => { if (held || !queue.length) return; held = true; const { use, done } = queue.shift(); await use({}); held = false; done(); void next(); };
  return { held: () => held, queued: () => queue.length, request: (name, { signal }, use) => new Promise((done, fail) => {
    const entry = { use, done }; queue.push(entry);
    signal.addEventListener('abort', () => { const i = queue.indexOf(entry); if (i >= 0) { queue.splice(i, 1); fail(new Error('AbortError')); } }); void Promise.resolve().then(next); }) };
}

test('one hidden tab at a time keeps its stream, and the next one takes over', async () => {
  const locks = browserLocks(), turns = [], tab = name => createHiddenTurn(() => turns.push(name), locks), a = tab('a'), b = tab('b'), c = tab('c');
  a.wait(); await pause(5); b.wait(); c.wait(); await pause(5);
  assert.deepEqual(turns, ['a']); assert.deepEqual([a.mine(), b.mine()], [true, false]);
  a.wait(); await pause(5); assert.equal(a.mine(), true, 'asking again while holding it changes nothing'); assert.equal(locks.queued(), 2);
  a.end(); await pause(5); assert.deepEqual(turns, ['a', 'b'], 'shown again: the next hidden tab is told'); assert.equal(a.mine(), false);
  c.end(); a.wait(); b.end(); await pause(5); assert.deepEqual(turns, ['a', 'b', 'a'], 'c left the queue'); a.end(); await pause(5);
  b.wait(); b.end(); await pause(5); assert.equal(b.mine(), false); assert.equal(locks.held(), false, 'hidden and shown at once leaves nothing behind');
  const none = createHiddenTurn(() => turns.push('none'), null); none.wait(); none.end(); assert.equal(none.mine(), false);
});

test('a gateway error is a drop, not a refusal; a fault in the page keeps the stream', async t => {
  const answers = [502, 200], events = [], asked = []; let live;
  t.mock.method(console, 'error', () => {});
  live = createLiveUpdates({ onEvent: event => { events.push(event.event); if (event.event === 'bad') throw new Error('page fault'); },
    request: async (url, { signal }) => { asked.push(Date.now()); const status = answers.shift(); return new Response(status === 200 ? new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('event: bad\ndata: {}\n\nevent: change\ndata: {}\n\n')); signal.addEventListener('abort', () => controller.error(new Error('aborted'))); } }) : 'x', { status }); } });
  t.after(() => live.stop()); live.start();
  await until(() => events.length === 2, 'both events'); assert.ok(asked[1] - asked[0] < 2000, 'asked again after a second');
  assert.equal(live.connected(), true); assert.equal(console.error.mock.callCount(), 1);
});

test('coming back to a stream that missed a comment replaces it and says so', async t => {
  t.mock.timers.enable({ apis: ['Date'] }); const down = []; let asked = 0;
  const live = createLiveUpdates({ onDown: failures => down.push(failures), request: async (_, { signal }) => { asked++; return new Response(new ReadableStream({ start(controller) { signal.addEventListener('abort', () => controller.error(new Error('aborted'))); } })); } });
  live.start(); await new Promise(setImmediate); t.mock.timers.tick(15000); live.wake(); assert.equal(asked, 1);
  t.mock.timers.tick(10000); live.wake(); assert.equal(asked, 2); assert.deepEqual(down, [0], 'the slow re-read covers the gap'); await new Promise(setImmediate); assert.equal(live.connected(), true); live.stop();
});
