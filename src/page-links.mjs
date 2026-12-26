import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { sendBufferedResponse } from './http-response.mjs';
import { previewType } from './media-streams.mjs';
import { tr } from './i18n.mjs';

/**
 * Links that open an HTML page of a device on the user's phone (wb device read with "link", for the assistant). Home takes a
 * copy of the page and of the files it names in its own folder, and the remote-access gateway serves that copy under a share
 * link: it opens without signing in and with the device asleep, shows nothing else of the device, and ends by itself.
 * The page runs in a sandbox of its own origin, so its scripts work and cannot act as Workbench.
 */
const PAGE = /\.html?$/i, SCANNED = /\.(?:html?|css|m?js)$/i, SCRIPT = /js$/i, DAYS = 15, FILES = 100, ASKED = 300, BYTES = 40 * 1024 * 1024;
// wb waits five minutes for its answer: copying stops well before, so no link is made that nobody hears of.
const COPY_MS = 150000;
const KINDS = 'html?|css|m?js|json|csv|tsv|txt|xml|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|wasm|mp4|webm|mp3|wav';
const SANDBOX = 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';
/** A page without an origin may not touch storage or cookies, and one try ends its script: it gets a store that lasts as long as the page. */
const STORAGE = `<script>(()=>{const make=()=>Object.create({getItem(k){return Object.hasOwn(this,k)?String(this[k]):null},setItem(k,v){Object.defineProperty(this,k,{value:String(v),configurable:true,enumerable:true,writable:true})},removeItem(k){delete this[k]},clear(){for(const k of Object.keys(this))delete this[k]},key(i){return Object.keys(this)[i]??null},get length(){return Object.keys(this).length}});`
  + `for(const name of['localStorage','sessionStorage'])try{window[name].length}catch{Object.defineProperty(window,name,{value:make(),configurable:true})}`
  + `try{document.cookie}catch{const jar=new Map;Object.defineProperty(document,'cookie',{configurable:true,get:()=>[...jar].map(([k,v])=>k+'='+v).join('; '),set:v=>{const[,k,w]=/^\\s*([^=;]*)=?([^;]*)/.exec(v);jar.set(k.trim(),w.trim())}})}})()</script>`;

/** The text of a page, style sheet or script in the encoding it declares; undeclared text that is not UTF-8 is taken as Chinese. */
export function decode(bytes) {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const named = wide || (isUtf8(bytes) ? 'utf-8' : /charset\s*=?\s*["']?([\w-]{2,20})/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] || 'gb18030');
  try { return new TextDecoder(named).decode(bytes); } catch { return new TextDecoder('gb18030').decode(bytes); }
}
const entities = value => value.replace(/&(?:amp|quot|apos|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (all, dec, hex) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0; return code ? code <= 0x10ffff ? String.fromCodePoint(code) : all : { '&amp;': '&', '&quot;': '"', '&apos;': "'" }[all.toLowerCase()] ?? all;
});

/** Files a page, style sheet or script names by a relative path: `sure` when it loads or links them, else a string that looks like one. */
export function references(source) {
  // Strings in scripts and data write a quote, a slash or a Chinese name with a backslash.
  const text = source.includes('\\') ? source.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))).replace(/\\(["'`/])/g, '$1') : source;
  const found = new Map(), add = (value, sure) => {
    const path = entities(String(value || '').trim());
    if (/\.[a-z0-9]{1,8}$/i.test(path.replace(/[?#].*$/s, '')) && !/^(?:https?|data|blob|mailto|tel|javascript|about|sms|weixin):|^\/\/|^[#?]|\$\{|\{\{/i.test(path)) found.set(path, sure || found.get(path) || false);
  };
  for (const [, , value] of text.matchAll(/\b(?:src|href|poster)\s*=\s*(["'])(.*?)\1/gis)) add(value, true);
  for (const [, value] of text.matchAll(/\b(?:src|href|poster)\s*=\s*([^"'\s>`]+)/gi)) add(value, true);
  for (const [, , value] of text.matchAll(/\bsrcset\s*=\s*(["'])(.*?)\1/gis)) for (const part of value.replace(/\s+/g, ' ').split(/ [\d.]+[wx] ?(?:,|$)|, /)) add(part, true);
  for (const [, double, single, plain] of text.replace(/&quot;|&#39;/g, '"').matchAll(/\burl\(\s*(?:"([^"\n]{1,2000})"|'([^'\n]{1,2000})'|([^\s"'()]{1,2000}))\s*\)/gi)) add(double || single || plain, true);
  for (const [, , value] of text.matchAll(/@import\s+(["'])(.*?)\1/gi)) add(value, true);
  for (const [, , value] of text.matchAll(new RegExp(`(["'\`])([^"'\`\\n<>]{1,300}\\.(?:${KINDS}))(?:[?#][^"'\`\\n<>]{0,200})?\\1`, 'gi'))) add(value, false);
  return [...found].map(([path, sure]) => ({ path, sure }));
}
/** The place of a named file below the page's folder, or null: outside it, hidden, or an address only that device understands. */
function below(from, path) {
  let plain = path.replace(/[?#].*$/s, ''); try { plain = decodeURIComponent(plain); } catch {}
  plain = plain.replace(/\\/g, '/'); if (!plain || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(plain) || /[%\x00-\x1f\x7f]/.test(plain)) return null;
  const at = posix.normalize(posix.join(posix.dirname(from), plain)); return at.endsWith('/') || at.split('/').some(part => part.startsWith('.')) ? null : at;
}
/** The place a page's relative names start from: its own, or what its <base> says; null when that is on another site. */
function startOf(name, text) {
  const base = PAGE.test(name) && /<base\s[^>]{0,500}?\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(text.slice(0, 65536))?.[1];
  return !base ? name : /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(base) ? null : posix.join(posix.dirname(name), base.replace(/[?#].*$/s, '') + (base.endsWith('/') ? 'x' : ''));
}
/** The page as it is served: in UTF-8, with the store at the start of its head (before anything else, a doctype would not count). */
function served(text) {
  const at = /^(?:\s+|<!--[\s\S]*?-->|<\?[^>]*>|<!doctype[^>]*>|<html(?:\s[^>]*)?>|<head(?:\s[^>]*)?>)*/i.exec(text)[0].length;
  return Buffer.from(text.slice(0, at) + STORAGE + text.slice(at));
}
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
    const page = await read(path), at = /^[a-z]:|\\/i.test(page.path) ? win32 : posix, folder = at.dirname(page.path), name = at.basename(page.path).replace(/[%\\\x00-\x1f\x7f]/g, '_');
    const inside = plainPath(at.join(folder, 'x').slice(0, -1)), files = new Map(), missing = new Set(), asked = new Set([name]), until = Date.now() + this.copyMs;
    let bytes = 0, reads = 0, full = false, next = [], root = name;
    const keep = (place, data) => {
      const text = SCANNED.test(place) ? decode(data) : null; bytes += data.length;
      files.set(place, PAGE.test(place) ? served(text) : text !== null && !isUtf8(data) ? Buffer.from(text) : data);
      if (text === null) return; const start = startOf(place, text); if (place === name) root = start; if (start === null) return;
      for (const { path: named, sure } of references(text)) {
        // A script names files from where it stands (import) or from where the page stands (fetch).
        const loads = sure && !SCRIPT.test(place), places = new Set([below(start, named), ...(SCRIPT.test(place) && root !== null ? [below(root, named)] : [])]);
        for (const one of places) if (one === null) { if (loads) missing.add(named); } else if (!asked.has(one)) { asked.add(one); next.push([one, loads]); }
      }
    };
    keep(name, Buffer.from(page.data, 'base64'));
    while (next.length) {
      const list = next; next = [];
      // Two at a time; what would pass a limit is not read from the device at all.
      const worker = async () => {
        for (let one; (one = list.shift());) {
          const [place, loads] = one;
          try {
            full ||= files.size >= FILES || reads >= ASKED || Date.now() > until; if (full) throw new Error('limit'); reads++;
            const file = await read(at.join(folder, at === win32 ? place.replace(/\//g, '\\') : place)), data = Buffer.from(file.data, 'base64');
            // A shortcut out of the folder would publish something the page's folder does not hold.
            if (!plainPath(file.path).startsWith(inside)) throw new Error('outside');
            if (files.size >= FILES || bytes + data.length > BYTES) { full = true; throw new Error('limit'); }
            keep(place, data);
          } catch { if (loads) missing.add(place); }
        }
      };
      await Promise.all([worker(), worker()]);
    }
    await this.prune();
    const id = randomUUID(), own = join(this.dir, id); await mkdir(own, { recursive: true, mode: 0o700 });
    try {
      const names = [...files.keys()]; for (const [index, file] of names.entries()) await writeFile(join(own, String(index)), files.get(file), { mode: 0o600 });
      const link = await this.access.shares('create', { scope: { kind: 'page', page: id, file: name, title: name.slice(0, 120) }, mode: 'ro', ttlMs: DAYS * 86400000 });
      await this.#save({ id, share: link.id, nodeId, paths: [...new Set([path, page.path])], expiresAt: link.expiresAt, files: names });
      return { device, path, url: link.url, expiresAt: new Date(link.expiresAt).toISOString(), files: names.length, ...(missing.size ? { missing: [...missing].slice(0, 20), missingCount: missing.size } : {}) };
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
    const link = await this.#load(id), index = link && link.expiresAt > this.now() ? link.files.indexOf(name) : -1;
    if (index < 0) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); return res.end('Not found'); }
    const bytes = await readFile(join(this.dir, id, String(index)));
    // The page's own origin is none at all: what it loads by script, and its fonts, need the permission to be read.
    const type = previewType(name), headers = { 'Content-Type': !type.includes(';') || isUtf8(bytes) ? type : type.split(';')[0], 'Content-Security-Policy': SANDBOX, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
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
