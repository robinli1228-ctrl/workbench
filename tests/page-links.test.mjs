// Links that open a copy of an HTML page on the phone: what comes along, who can open it, and what such a page may do.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createAuthStore } from '../modules/remote-access/src/auth.mjs';
import { createGateway } from '../modules/remote-access/src/gateway.mjs';
import { PageLinks } from '../src/page-links.mjs';
import { decode, references } from '../src/page-files.mjs';
import { createDeviceOperations } from '../src/device-operations-home.mjs';
import { Store } from '../src/store.mjs';

const HOST = 'xxxxx.example.com', PAGE = `<!doctype html><link rel="stylesheet" href="css/a.css"><img src='img/图 1.png'><img srcset="b.png 1x, img/c.png 2x"><img src=plain.gif><a href="detail.html#top">more</a>
<a href="https://xxxxx.example/x.html">out</a><a href="/root.html">root</a><img src="../above.png"><img src="gone.png"><img src="data:image/png;base64,AAAA"><script>fetch("data.json?v=1");const other='later.csv';</script><script type="module" src="js/m.mjs"></script>`;
const FILES = { 'report.html': PAGE, 'css/a.css': 'body{background:url(bg.jpg)}', 'css/bg.jpg': 'JPG', 'img/图 1.png': 'PNG1', 'b.png': 'B', 'img/c.png': 'C', 'plain.gif': 'G', 'detail.html': '<p>detail', 'data.json': '{"a":1}', 'js/m.mjs': 'import "./n.mjs";fetch("late.json")', 'js/n.mjs': 'export{}', 'late.json': '[]', 'private.txt': 'not named' };
/** A served page without the store that Home puts at the start of its head. */
const bare = text => text.replace(/<script>\(\(\)=>\{const own=.*?<\/script>/s, '');

/** Home's copy store behind the real gateway; `device` holds the files by full path. */
async function setup(t, { files = FILES, folder = '/reports/', tunnel = true, pages = 1, real = {}, copyMs } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wb-pages-')), auth = await createAuthStore({ stateDir: join(dir, 'auth') }), seen = [], asked = []; let clock = Date.now();
  await auth.setPassword('a long enough password');
  const shares = async (action, input) => { if (action === 'revoke') return { ok: await auth.revokeShare(input.id) }; const share = await auth.createShare(input); return { ...share, url: `https://${HOST}/s/${share.token}` }; };
  const links = new PageLinks({ dir: join(dir, 'pages'), access: { shares, status: async () => ({ capabilities: { shares: 1, pages }, tunnel: { enabled: tunnel } }) }, now: () => clock, copyMs });
  const home = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers }); const at = decodeURIComponent(new URL(req.url, 'http://x').pathname).match(/^\/api\/page-links\/([a-f0-9-]{36})\/(.+)$/);
    if (at) return void links.serve(req, res, at[1], at[2]); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"home":true}');
  });
  await new Promise(resolve => home.listen(0, '127.0.0.1', resolve));
  const gateway = createGateway({ config: { publicOrigin: `https://${HOST}`, homeUrl: `http://127.0.0.1:${home.address().port}` }, auth, readHomeToken: async () => 'home-token' });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(async () => { gateway.close(); home.close(); gateway.closeAllConnections(); home.closeAllConnections(); await rm(dir, { recursive: true, force: true }); });
  const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => { const req = http.request({ host: '127.0.0.1', port: gateway.address().port, path, method, headers: { host: HOST, ...headers } }, res => { let text = ''; res.on('data', part => { text += part; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text })); }); req.on('error', reject); req.end(); });
  const read = async path => { asked.push(path); const name = path.replaceAll('\\', '/').slice(folder.length); if (!Object.hasOwn(files, name)) throw new Error('device_read: not_found'); return { path: real[path] || path, data: Buffer.from(files[name]).toString('base64') }; };
  const create = (name = 'report.html') => links.create({ nodeId: 'mac', device: 'Mac', path: (folder.includes(':') ? folder.replaceAll('/', '\\') : folder) + name, read });
  return { dir: join(dir, 'pages'), state: join(dir, 'auth', 'auth.json'), port: gateway.address().port, auth, links, seen, asked, get, create, pass: ms => { clock += ms; } };
}

test('what a page names: tags, sets, styles and strings, but no addresses elsewhere', () => {
  const named = Object.fromEntries(references(PAGE).map(item => [item.path, item.rank]));
  assert.deepEqual(named, { 'css/a.css': 0, 'img/图 1.png': 0, 'plain.gif': 0, 'detail.html#top': 1, '/root.html': 1, '../above.png': 0, 'gone.png': 0, 'js/m.mjs': 0, 'b.png': 0, 'img/c.png': 0, 'data.json?v=1': 0 });
  const names = (text, kind) => references(text, kind).map(item => item.path);
  // A file that is only mentioned stays where it is; a picture in a script's data may be shown.
  assert.deepEqual(names('<p>reads "config/settings.json" and "src/a.js"</p><script>const F=[{file:"src/m0.js",shot:"shots/1.png"}];log(\'say "x.csv"\')</script>'), ['shots/1.png']);
  assert.deepEqual(names('<script>d3.csv("a.csv");x.open("GET", "b.json");import("./c.js");$.ajax({url:"d.json"});new Worker("e.js");img.src=item.path;x="<img src=\'"+n+".png\'>"</script><script type="module">import f from "./f.js";export{g}from"./g.js"</script>'), ['a.csv', 'b.json', './c.js', 'd.json', 'e.js', './f.js', './g.js']);
  assert.deepEqual(names('<meta http-equiv="refresh" content="0; url=html/index.html"><BODY BACKGROUND=bg.gif><a href="run.log">'), ['bg.gif', 'run.log', 'html/index.html']);
  assert.deepEqual(names('<img alt="A -> B" src="flow.png"><a title=\'1 > 0\' href="b.html">x</a><img src="c.png" alt="x<y"><p title="open>it\'s <img src=d.png>'), ['flow.png', 'b.html', 'c.png', 'd.png']);
  assert.deepEqual(names('@import "b.css";a{background:url(c.png)} /* src="d.js" */', 'css'), ['c.png', 'b.css']);
  const started = Date.now(); references(`<img src="data:image/png;base64,${'A'.repeat(4e6)}">${'"'.repeat(2e4)}`); assert.ok(Date.now() - started < 3000, 'a large page with its images inside');
});

test('the copy holds the page and what it names below its folder; nothing else can be read', async t => {
  const h = await setup(t), link = await h.create(), at = new URL(link.url);
  assert.deepEqual([link.device, link.path, link.files, link.with.length], ['Mac', '/reports/report.html', 12, 11]); assert.deepEqual([...link.missing].sort(), ['../above.png', '/root.html', 'gone.png']); assert.ok(!h.asked.some(path => path.includes('above') || path.includes('root.html')));
  const open = await h.get(at.pathname, { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' }); assert.deepEqual([open.status, open.headers.location, open.headers['set-cookie']], [302, `${at.pathname}/report.html`, undefined]);
  const page = await h.get(open.headers.location, { accept: 'text/html' }); assert.equal(bare(page.text), PAGE); assert.ok(page.text.startsWith('<!doctype html><script>')); assert.equal(page.headers['cache-control'], 'private, no-cache'); assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(page.headers['content-security-policy'], /^sandbox allow-scripts/); assert.ok(!page.headers['content-security-policy'].includes('same-origin')); assert.equal(page.headers['referrer-policy'], 'no-referrer');
  // From inside the sandbox a page's requests come from no origin and count as cross-site.
  const inside = { origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', cookie: '__Host-wb-access=xxxxx' };
  for (const [name, type] of [['css/a.css', 'text/css'], ['css/bg.jpg', 'image/jpeg'], ['img/%E5%9B%BE%201.png', 'image/png'], ['data.json', 'application/json'], ['js/n.mjs', 'text/javascript'], ['late.json', 'application/json'], ['detail.html', 'text/html']]) {
    const got = await h.get(`${at.pathname}/${name}`, inside); assert.deepEqual([got.status, bare(got.text), got.headers['access-control-allow-origin'], got.headers['content-type'].split(';')[0]], [200, FILES[decodeURIComponent(name)], '*', type], name);
  }
  assert.ok(h.seen.every(({ headers }) => headers.authorization === 'Bearer home-token' && !headers.cookie && !headers.origin && !headers['sec-fetch-site'] && headers['x-workbench-guest'] === '1'));
  for (const name of ['private.txt', 'link.json', '0', '../link.json', 'css/%2e%2e/0', '%2e%2e/%2e%2e/api/state', 'gone.png']) { const got = await h.get(`${at.pathname}/${name}`, inside); assert.ok([400, 401, 403, 404].includes(got.status), `${name}: ${got.status}`); assert.ok(!got.text.includes('home')); }
  assert.equal((await h.get(`${at.pathname}/report.html`, inside, 'POST')).status, 403);
});

test('a page link is no login: its token opens nothing else, and the owner keeps theirs', async t => {
  const h = await setup(t), { url } = await h.create(), token = url.split('/').at(-1), asGuest = { cookie: `__Host-wb-share=${token}`, accept: 'application/json' };
  h.seen.length = 0; for (const [path, status] of [['/api/state', 401], ['/api/projects', 401], ['/media/x', 401], ['/', 410]]) assert.equal((await h.get(path, asGuest)).status, status, path); assert.equal(h.seen.length, 0);
  const { token: login } = await h.auth.login('a long enough password'), owner = { cookie: `__Host-wb-access=${login}` };
  assert.equal((await h.get('/api/state', owner)).status, 200); assert.equal((await h.get(new URL(url).pathname, owner)).headers.location, `/s/${token}/report.html`);
  // Requests of a page with no origin of its own are refused everywhere else, whatever cookie came along.
  assert.equal((await h.get('/api/state', { ...owner, origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  const group = await h.auth.createShare({ scope: { kind: 'group', projectId: 'p' }, mode: 'ro', ttlMs: 60000 }), shared = await h.get(`/s/${group.token}`); assert.deepEqual([shared.status, shared.headers.location], [302, '/?share=group&mode=ro&projectId=p'], 'chat links work as before');
  assert.equal((await h.get(`/s/${group.token}/report.html`)).status, 410); assert.equal((await h.get(`/s/${'A'.repeat(43)}/report.html`)).status, 410);
});

test('videos are read in ranges; a link ends when it is taken back, and its copy with it', async t => {
  const h = await setup(t, { files: { 'a.html': '<video src="v.mp4">', 'v.mp4': '0123456789' } }), link = await h.create('a.html'), at = new URL(link.url).pathname;
  const range = async value => { const got = await h.get(`${at}/v.mp4`, { range: value }); return [got.status, got.text, got.headers['content-range']]; };
  assert.deepEqual([await range('bytes=0-1'), await range('bytes=8-'), await range('bytes=-3'), await range('bytes=20-')], [[206, '01', 'bytes 0-1/10'], [206, '89', 'bytes 8-9/10'], [206, '789', 'bytes 7-9/10'], [416, '', 'bytes */10']]);
  const again = await h.create('a.html'); assert.notEqual(again.url, link.url); assert.equal((await readdir(h.dir)).length, 2);
  assert.equal((await h.links.revoke({ nodeId: 'mac', device: 'Mac', path: '/reports/a.html' })).revoked, 2); assert.equal((await h.get(`${at}/a.html`)).status, 410); assert.deepEqual(await readdir(h.dir), []);
  await h.create('a.html'); h.pass(15 * 86400000 + 1000); await h.links.prune(); assert.deepEqual(await readdir(h.dir), []);
});

test('a page keeps its encoding, its base folder and the names its scripts write in their own way', async t => {
  const gbk = Buffer.concat([Buffer.from('<!DOCTYPE html>\n<html lang="zh"><head data-a="1"><meta charset="gb2312"><base href="files/"><h1>'), Buffer.from([0xb1, 0xa8, 0xb8, 0xe6]), Buffer.from('</h1><img src="'), Buffer.from([0xcd, 0xbc]), Buffer.from('.png"><script src="a.js"></script>')]);
  const h = await setup(t, { files: { 'r.html': gbk, 'files/图.png': 'P', 'files/a.js': 'const a="\\u56fe2.png",b="img\\/b.png",c="<img src=\\"img/c.png\\">";', 'files/图2.png': '2', 'files/img/b.png': 'B', 'files/img/c.png': 'C', 'files/t.csv': 'x' } }), link = await h.create('r.html');
  assert.deepEqual([link.files, link.missing], [6, undefined]); const page = await h.get(`${new URL(link.url).pathname}/r.html`);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8'); assert.ok(page.text.includes('<h1>报告</h1><img src="图.png">')); assert.ok(page.text.startsWith('<!DOCTYPE html>\n<html lang="zh"><head data-a="1"><script>'));
  assert.equal(decode(Buffer.from('\ufeff<p>报告', 'utf16le')).text, '<p>报告'); assert.equal(decode(Buffer.from([0xb1, 0xa8])).text, '报'); assert.equal(decode(Buffer.from('<meta charset=nonsense>é', 'latin1')).text.slice(0, 23), '<meta charset=nonsense>');
  // One cut character does not make a script Chinese, nor does a charset that it only talks about make it UTF-8.
  const cut = Buffer.concat([Buffer.from('log="开始运行'), Buffer.from('文').subarray(0, 2), Buffer.from('"')]); assert.deepEqual(decode(cut, 'js', 'utf-8'), { text: 'log="开始运行\ufffd"', encoding: 'utf-8' }); assert.equal(decode(cut).encoding, 'utf-8');
  assert.equal(decode(Buffer.concat([Buffer.from('type="x; charset=utf-8";a="'), Buffer.from([0xb1, 0xa8])]), 'js', 'gb2312').text, 'type="x; charset=utf-8";a="报');
  const named = text => references(text).map(item => item.path);
  assert.deepEqual(named('<img srcset="a.png 1x,b.png 2x, c.png 3x"><div style="background:url(&quot;d e.png&quot;)"><a href="x?file=.env">').sort(), ['a.png', 'b.png', 'c.png', 'd e.png']);
  assert.deepEqual(named("url(a.png) url( 'b c.png' ) <img src=\"R&#38;D.png\">").sort(), ['R&D.png', 'a.png', 'b c.png']);
  const outer = await setup(t, { files: { 'r.html': '<base href="https://xxxxx.example/"><img src="a.png">', 'a.png': 'A' } }); assert.equal((await outer.create('r.html')).files, 1); assert.equal(outer.asked.length, 1);
});

test('a page saved by a browser, a report with its pictures in a zip, texts and PDFs', async t => {
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex'), h = await setup(t, { files: { 'r.html': '<link rel=stylesheet href="r_files/css2"><script src="r_files/jq.js.download"></script><img src="r_files/640"><img src="img//a.png"><img src=".//img/a.png"><a href="run.log">l</a><a href="b.pdf">p</a><a href="c.zip">z</a>', 'r_files/css2': 'p{}', 'r_files/jq.js.download': 'fetch("d.json")', 'd.json': '{}', 'r_files/640': png, 'img/a.png': png, 'run.log': '日志', 'b.pdf': '%PDF-1.7 \u0000', 'c.zip': 'PK\u0000' } }), link = await h.create('r.html'), at = new URL(link.url).pathname;
  assert.deepEqual([link.files, link.missing], [9, undefined]);
  for (const [name, type] of [['r_files/css2', 'text/css; charset=utf-8'], ['r_files/jq.js.download', 'text/javascript; charset=utf-8'], ['r_files/640', 'image/png'], ['img//a.png', 'image/png'], ['/img/a.png', 'image/png'], ['run.log', 'text/plain; charset=utf-8'], ['b.pdf', 'application/pdf'], ['c.zip', 'application/octet-stream']]) {
    const got = await h.get(`${at}/${name}`); assert.deepEqual([got.status, got.headers['content-type'], Boolean(got.headers['content-security-policy'])], [200, type, name !== 'b.pdf'], name);
  }
  const body = deflateRawSync('{"path":"data/shot.png"}'), entry = Buffer.from('report.json'), head = (sign, more, fields) => { const bytes = Buffer.alloc(more); bytes.write(sign, 'latin1'); for (const [offset, value, size = 2] of fields) bytes.writeUIntLE(value, offset, size); return bytes; };
  const local = Buffer.concat([head('PK\x03\x04', 30, [[8, 8], [26, entry.length]]), entry, body]), central = Buffer.concat([head('PK\x01\x02', 46, [[10, 8], [20, body.length, 4], [28, entry.length]]), entry]);
  const zip = Buffer.concat([local, central, head('PK\x05\x06', 22, [[10, 1], [16, local.length, 4]])]).toString('base64');
  assert.deepEqual(references(`<script>window.report="data:application/zip;base64,${zip}"</script>`), [{ path: 'data/shot.png', rank: 2, as: null }]); assert.deepEqual(references('<script>x="data:application/zip;base64,UEsDBAAAAA"</script>'), []);
});

test('nothing outside the folder, nothing hidden, and what cannot come along is named', async t => {
  const h = await setup(t, { files: { 'r.html': '<a href="in.pdf"></a><a href="out.pdf"></a><a href=".env.js"></a><a href=".git/a.js"></a><a href="50%25.pdf"></a><a href="pub.txt"></a>', 'in.pdf': 'I', 'pub.txt': 'S', 'out.pdf': 'SECRET', '.env.js': 'S', '.git/a.js': 'S', '50%.pdf': '5' }, real: { '/reports/out.pdf': '/home-of-xxxxx/out.pdf', '/reports/pub.txt': '/reports/.private.txt' } }), link = await h.create('r.html');
  assert.deepEqual([link.files, [...link.missing].sort(), link.missingCount], [2, ['.env.js', '.git/a.js', '50%25.pdf', 'out.pdf', 'pub.txt'], 5]); assert.deepEqual(h.asked, ['/reports/r.html', '/reports/in.pdf', '/reports/out.pdf', '/reports/pub.txt']);
  // A page reached by a shortcut brings what lies next to the real one.
  const latest = await setup(t, { files: { 'latest.html': '<img src="a.png">', 'run/a.png': 'A' }, real: { '/reports/latest.html': '/reports/run/page.html' } }), made = await latest.create('latest.html'); assert.deepEqual([made.files, made.missing], [2, undefined]);
  assert.equal((await latest.links.revoke({ nodeId: 'mac', device: 'Mac', path: '/reports/run/page.html' })).revoked, 1);
});

test('a page that names too much stops reading from the device at the limit', async t => {
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`p${i}.jpg`, 'x'])), h = await setup(t, { files: { 'r.html': Object.keys(many).map(name => `<img src="${name}">`).join(''), ...many } }), link = await h.create('r.html');
  assert.deepEqual([link.files, link.missing.length, link.missingCount], [100, 20, 51]); assert.ok(h.asked.length <= 102, String(h.asked.length));
  const big = Buffer.alloc(9 * 1024 * 1024), heavy = await setup(t, { files: { 'r.html': Array.from({ length: 30 }, (_, i) => `<img src="b${i}.jpg">`).join(''), ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`b${i}.jpg`, big])) } }), part = await heavy.create('r.html');
  assert.deepEqual([part.files, part.missingCount], [5, 26]); assert.ok(heavy.asked.length <= 7, String(heavy.asked.length));
  // What the page loads itself comes before its links and before pictures in its data, however late it is named.
  const pages = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`f${i}.html`, 'x'])), index = await setup(t, { files: { 'r.html': `<script>const L=${JSON.stringify(Array.from({ length: 400 }, (_, i) => `IMG_${i}.jpg`))}</script>${Object.keys(pages).map(name => `<a href="${name}">x</a>`).join('')}<link rel="stylesheet" href="a.css"><script src="sorter.js"></script>`, 'a.css': '@import "b.css";', 'b.css': 'x', 'sorter.js': 'x', ...pages } }), sorted = await index.create('r.html');
  assert.deepEqual([sorted.with.slice(0, 3).sort(), sorted.files, sorted.missingCount], [['a.css', 'b.css', 'sorter.js'], 100, 24]);
  const slow = await setup(t, { copyMs: -1 }), some = await slow.create(); assert.equal(some.files, 1); assert.equal(slow.asked.length, 1);
});

test('a page link is kept apart from chat links, so an older relay does not take its token for a login', async t => {
  const h = await setup(t), { url } = await h.create(), token = url.split('/').at(-1), saved = JSON.parse(await readFile(h.state, 'utf8'));
  assert.equal(Object.keys(saved.pages).length, 1); assert.deepEqual(saved.shares || {}, {}); assert.equal(await h.auth.verifyShare(token), null); assert.deepEqual(h.auth.listShares(), []);
  // The token in an address decides which copy is read, however the rest of it is written.
  const group = await h.auth.createShare({ scope: { kind: 'group', projectId: 'p' }, mode: 'ro', ttlMs: 60000 }); h.seen.length = 0;
  for (const path of [`/s/${group.token}/..%2f${token}/report.html`, `/s/${token}%2f..%2f..%2fapi/state`, `/s/${token}/..%2f..%2fapi%2fstate`]) { const got = await h.get(path); assert.ok(got.status !== 200 || bare(got.text) === PAGE, path); }
  assert.ok(h.seen.every(({ url: asked }) => asked.startsWith('/api/page-links/')));
  // A body on a read goes nowhere.
  const text = await new Promise((resolve, reject) => { const inner = `PUT /api/language HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n`, socket = connect(h.port, '127.0.0.1'); let got = ''; socket.on('error', reject); socket.on('data', part => { got += part; }); socket.on('close', () => resolve(got)); setTimeout(() => socket.destroy(), 300); socket.write(`GET /s/${token}/report.html HTTP/1.1\r\nHost: ${HOST}\r\nTransfer-Encoding: chunked\r\n\r\n${inner.length.toString(16)}\r\n${inner}\r\n0\r\n\r\n`); });
  assert.match(text, /^HTTP\/1\.1 200/); assert.ok(h.seen.every(({ url: asked }) => asked !== '/api/language'));
  await h.auth.setPassword('another long password'); assert.equal((await h.get(new URL(url).pathname)).status, 410);
});

test('Windows paths, only HTML, and a reason when no link can work', async t => {
  const h = await setup(t, { folder: 'D:/报告/', files: { '100%.html': '<img src="img/a.png"><img src="IMG/b.png">', 'img/a.png': 'A', 'IMG/b.png': 'B' }, real: { 'D:\\报告\\IMG\\b.png': 'D:\\报告\\img\\b.png' } }), link = await h.create('100%.html');
  assert.deepEqual([link.files, link.missing, h.asked[1]], [3, undefined, 'D:\\报告\\img\\a.png']); const at = await h.get(new URL(link.url).pathname); assert.equal((await h.get(at.headers.location)).status, 200);
  await assert.rejects(h.create('a.pdf')); await assert.rejects(h.create('gone.html'), /not_found/); assert.equal((await readdir(h.dir)).length, 1);
  await assert.rejects(h.links.revoke({ nodeId: 'mac', device: 'Mac', path: 'D:/other.html' }), /100%\.html/); assert.equal((await h.links.revoke({ nodeId: 'mac', device: 'Mac', path: 'd:/报告//100%.html' })).revoked, 1);
  for (const options of [{ tunnel: false }, { pages: 0 }]) { const other = await setup(t, options); await assert.rejects(other.create()); assert.equal(other.asked.length, 0); }
});

test('wb device read takes "link" from the assistant only; a link is ended with the device away', async () => {
  const db = new Store(':memory:'), calls = [], pageLinks = { create: async ({ read, ...page }) => { calls.push(['create', page, (await read('/v/a.html')).data]); return 'made'; }, revoke: async page => { calls.push(['revoke', page]); return 'ended'; } }; let up = true;
  db.put('workers', { id: 'pc', name: 'PC', capabilities: { deviceRead: 4 } });
  const query = async (_, action, input) => { assert.deepEqual([action, input.raw, input.scope.all], ['device_read', true, true]); return { path: input.path, size: 2, modifiedAt: 'x', data: 'aGk=', nextOffset: null }; };
  const ask = (input, links = pageLinks) => createDeviceOperations({ db, online: () => up, data: '/xxxxx', query })({ action: 'read', device: 'PC', runId: 'r', ...input }, { owner: { deviceAccess: { pc: { read: 'all', write: 'all' } } }, usage: 'USAGE', keys: ['runId'], route: 'read', pageLinks: links });
  const page = { nodeId: 'pc', device: 'PC', path: '/v/a.html' };
  assert.equal(await ask({ path: '/v/a.html', link: true }), 'made'); up = false; assert.equal(await ask({ path: '/v/a.html', link: false }), 'ended'); assert.deepEqual(calls, [['create', page, 'aGk='], ['revoke', page]]); up = true;
  for (const bad of [{ path: '/a.html', link: 'yes' }, { link: true }, { path: '/a.html', link: true, tail: 2 }, { action: 'ls', path: '/a', link: true }]) await assert.rejects(ask(bad), /USAGE/, JSON.stringify(bad));
  await assert.rejects(ask({ path: '/a.html', link: true }, null), error => error.message !== 'USAGE'); await assert.rejects(ask({ path: '/a.html', link: false }, null), error => error.message !== 'USAGE'); db.close?.();
});
