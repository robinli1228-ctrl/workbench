import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { sendBufferedResponse } from './http-response.mjs';
import { LINKS, SHOWS, below, decode, kindOf, references, startOf, typeOf, withStandIns } from './page-files.mjs';
import { tr } from './i18n.mjs';

/**
 * Links that open an HTML page of a device on the user's phone (wb device read with "link", for the assistant). Home takes a
 * copy of the page and of the files it names in its own folder, and the remote-access gateway serves that copy under a share
 * link: it opens without signing in and with the device asleep, shows nothing else of the device, and ends by itself.
 * The page runs in a sandbox of its own origin, so its scripts work and cannot act as Workbench.
 */
const PAGE = /\.html?$/i, DAYS = 15, FILES = 100, ASKED = 300, BYTES = 40 * 1024 * 1024;
// wb waits five minutes for its answer: copying stops well before, so no link is made that nobody hears of.
const COPY_MS = 150000;
const SANDBOX = 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';
const plainPath = path => { const same = String(path).replace(/\\/g, '/').replace(/(?!^)\/+/g, '/'); return /^(?:[a-z]:|\/\/)/i.test(same) ? same.toLowerCase() : same; };

export class PageLinks {
  /** `access` is Home's side of remote access: status(), and shares(action, input) for the links themselves. */
  constructor({ dir, access, now = () => Date.now(), copyMs = COPY_MS }) { Object.assign(this, { dir, access, now, copyMs }); }

  /** `read(path)` copies one whole file from the device: {path (the real one), data (Base64)}. */
  async create({ nodeId, device, path, read }) {
    if (!PAGE.test(path)) throw new Error(tr('pageLinks.onlyPages'));
    const status = await this.access.status();
    if (status.capabilities?.pages !== 1) throw new Error(tr('pageLinks.upgrade'));
    if (!status.tunnel?.enabled) throw new Error(tr('pageLinks.closed'));
    const until = Date.now() + this.copyMs, page = await read(path), at = /^[a-z]:|\\/i.test(page.path) ? win32 : posix, folder = at.dirname(page.path), inside = plainPath(at.join(folder, 'x').slice(0, -1));
    const name = at.basename(page.path).replace(/[%\\\x00-\x1f\x7f]/g, '_'), files = new Map(), taken = new Set([name]), outside = new Map();
    // What the page loads comes before what it links to, and that before pictures its scripts may show.
    const wanted = new Map(), queues = [[], [], []], next = [0, 0, 0];
    const want = (place, { rank, as }, told) => {
      const known = wanted.get(place); if (known) { known.told ||= told; known.as ||= as; if (rank >= known.rank) return; known.rank = rank; }
      else if (rank === SHOWS && wanted.size >= ASKED) return; else wanted.set(place, { rank, as, told });
      queues[rank].push(place);
    };
    const pick = () => { for (const [rank, queue] of queues.entries()) while (next[rank] < queue.length) { const place = queue[next[rank]++]; if (!taken.has(place)) { taken.add(place); return place; } } };
    let bytes = 0, reads = 0, full = false, root = name, encoding = null;
    const keep = (place, data, as = null) => {
      const kind = kindOf(place, as), read = kind && decode(data, kind, encoding), body = kind === 'html' ? Buffer.from(withStandIns(read.text)) : kind && read.encoding !== 'utf-8' ? Buffer.from(read.text) : data;
      bytes += data.length; files.set(place, { data: body, type: typeOf(place, kind, body) }); if (!kind) return;
      const start = kind === 'html' ? startOf(place, read.text) : place; if (place === name) { root = start; encoding = read.encoding; } if (start === null) return;
      for (const named of references(read.text, kind)) {
        // A script names files from where it stands (import) or from where the page stands (fetch); which one, only it knows.
        const told = kind !== 'js' && named.rank <= LINKS;
        for (const one of new Set([below(start, named.path), ...(kind === 'js' && root !== null ? [below(root, named.path)] : [])])) if (one !== null) want(one, named, told); else if (told) outside.set(named.path, named.rank);
      }
    };
    const fetch = async place => {
      const file = await read(at.join(folder, at === win32 ? place.replace(/\//g, '\\') : place)), real = plainPath(file.path), data = Buffer.from(file.data, 'base64');
      // A shortcut to a hidden file or out of the folder would publish something the page's folder does not show.
      if (!real.startsWith(inside) || real.slice(inside.length).split('/').some(part => part.startsWith('.'))) return;
      if (files.size >= FILES || bytes + data.length > BYTES) full = true; else keep(place, data, wanted.get(place).as);
    };
    keep(name, Buffer.from(page.data, 'base64'));
    // Two at a time; what would pass a limit is not read from the device at all.
    for (const running = new Set(); ;) {
      while (running.size < 2 && !full) {
        full = files.size + running.size >= FILES || reads >= ASKED || Date.now() > until; const place = full ? undefined : pick(); if (place === undefined) break;
        reads++; const one = fetch(place).catch(() => {}).finally(() => running.delete(one)); running.add(one);
      }
      if (!running.size) break; await Promise.race(running);
    }
    const missing = [...outside, ...[...wanted].filter(([place, { told, rank }]) => told && rank <= LINKS && !files.has(place)).map(([place, { rank }]) => [place, rank])].sort((a, b) => a[1] - b[1]).map(([place]) => place);
    await this.prune();
    const id = randomUUID(), own = join(this.dir, id); await mkdir(own, { recursive: true, mode: 0o700 });
    try {
      const kept = [...files]; for (const [index, [, file]] of kept.entries()) await writeFile(join(own, String(index)), file.data, { mode: 0o600 });
      const link = await this.access.shares('create', { scope: { kind: 'page', page: id, file: name, title: name.slice(0, 120) }, mode: 'ro', ttlMs: DAYS * 86400000 });
      await this.#save({ id, share: link.id, nodeId, paths: [...new Set([path, page.path])], expiresAt: link.expiresAt, files: kept.map(([place, { type }]) => ({ name: place, type })) });
      // The names are told, so that the assistant sees what the link publishes.
      return { device, path, url: link.url, expiresAt: new Date(link.expiresAt).toISOString(), files: kept.length, ...(kept.length > 1 ? { with: kept.slice(1, 31).map(([place]) => place) } : {}), ...(missing.length ? { missing: missing.slice(0, 20), missingCount: missing.length } : {}) };
    } catch (error) { await rm(own, { recursive: true, force: true }); throw error; }
  }
  /** Ends every link to that page. */
  async revoke({ nodeId, device, path }) {
    const all = (await this.#all()).filter(link => link.nodeId === nodeId && link.expiresAt > this.now()), links = all.filter(link => link.paths.some(one => plainPath(one) === plainPath(path)));
    if (!links.length) throw new Error(tr('pageLinks.none', { path, pages: [...new Set(all.map(link => link.paths[0]))].slice(0, 20).join(', ') || '-' }));
    for (const link of links) { await this.access.shares('revoke', { id: link.share }); await rm(join(this.dir, link.id), { recursive: true, force: true }); }
    return { device, path, revoked: links.length };
  }

  async #save(link) { const file = join(this.dir, link.id, 'link.json'); await writeFile(`${file}.tmp`, JSON.stringify(link), { mode: 0o600 }); await rename(`${file}.tmp`, file); }
  async #load(id) { try { return JSON.parse(await readFile(join(this.dir, id, 'link.json'), 'utf8')); } catch { return null; } }
  async #ids() { return (await readdir(this.dir).catch(() => [])).filter(id => /^[a-f0-9-]{36}$/.test(id)); }
  async #all() { return (await Promise.all((await this.#ids()).map(id => this.#load(id)))).filter(Boolean); }
  /** Copies whose link has ended go; one without a record is being written, or was left by a Home that stopped meanwhile. */
  async prune() {
    for (const id of await this.#ids()) {
      const link = await this.#load(id), made = link ? 0 : (await stat(join(this.dir, id)).catch(() => null))?.mtimeMs || 0;
      if (link ? link.expiresAt <= this.now() : made < this.now() - 3600000) await rm(join(this.dir, id), { recursive: true, force: true });
    }
  }

  /** One file of a copy, as the gateway asks for it. Names are looked up in the record, never on the disk. */
  async serve(req, res, id, name) {
    const link = await this.#load(id), wanted = name.replace(/\/{2,}/g, '/').replace(/^\//, ''), index = link && link.expiresAt > this.now() ? link.files.findIndex(file => file.name === wanted) : -1;
    if (index < 0) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); return res.end('Not found'); }
    const bytes = await readFile(join(this.dir, id, String(index))), { type } = link.files[index];
    // The page's own origin is none at all: what it loads by script, and its fonts, need the permission to be read. No browser shows a PDF in a sandbox.
    const headers = { 'Content-Type': type, ...(type === 'application/pdf' ? {} : { 'Content-Security-Policy': SANDBOX }), 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
    // Phones play a video only in ranges.
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, bytes.length - Number(range[2])), end = range[1] && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': end - start + 1 }); return res.end(bytes.subarray(start, end + 1));
    }
    return sendBufferedResponse(req, res, bytes, headers);
  }
}
