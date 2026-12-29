import { open, stat, realpath } from 'node:fs/promises';
import { constants, existsSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { relative, isAbsolute } from 'node:path';
import { TextIndex, queryVariants } from './text-index.mjs';
import { compressedStamp, openHistory } from './codex-rollout.mjs';
import { historyMessages, registeredNativeHistoryFile, listNativeSessions } from './native-sessions.mjs';
import { cleanUserText } from '../public/history-prompt.js';

/**
 * Full-text search of this device's registered native sessions (the ones the Sessions page lists; never other CLI history).
 * Only what the person typed and what the CLI answered is indexed: user and assistant text as the page shows it (context the
 * page hides, such as system reminders and command output, is stripped), never tool calls, tool output or reasoning.
 *
 * The index is a rebuildable file in the Worker's data directory (a damaged one is set aside and rebuilt). Every search
 * names all registered sessions, so the index follows that set: new ones are read, removed ones leave it. Each file is read
 * once and then only its new bytes; a replaced or truncated file is read again from the start; a last line still being
 * written waits. Reads run one at a time, in bounded slices, never through a symlink or outside the CLI's history folder.
 * Each hit carries the id the history page gives that message (`<session>:<line offset>[:<index>]`).
 */
const SLICE_BYTES = 4 * 1024 * 1024, CHUNK = 1024 * 1024, MAX_LINE = 8 * 1024 * 1024, PAUSE_MS = 100;
const sourceKey = (runtime, sessionId) => `${runtime}:${sessionId}`;
const inside = (root, path) => { const rel = relative(root, path); return !rel || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)); };

function openIndex(path, log) {
  try { return new TextIndex(path); }
  catch (error) {
    if (path === ':memory:' || !existsSync(path)) throw error;
    const aside = `${path}.damaged-${Date.now()}`;
    log.error?.('Native session index unreadable; rebuilding:', error.message);
    for (const suffix of ['', '-wal', '-shm']) { try { if (existsSync(path + suffix)) renameSync(path + suffix, aside + suffix); } catch {} }
    return new TextIndex(path);
  }
}

export class NativeSessionIndex {
  constructor({ path = ':memory:', log = console, schedule = (fn, ms) => setTimeout(fn, ms) } = {}) {
    Object.assign(this, { log, schedule });
    this.index = openIndex(path, log);
    this.index.db.exec(`CREATE TABLE IF NOT EXISTS sources(key TEXT PRIMARY KEY, runtime TEXT NOT NULL, session TEXT NOT NULL, path TEXT NOT NULL, root TEXT NOT NULL DEFAULT '',
      ino TEXT, size INTEGER NOT NULL DEFAULT 0, mtime REAL NOT NULL DEFAULT 0, offset INTEGER NOT NULL DEFAULT 0, head TEXT, complete INTEGER NOT NULL DEFAULT 0)`);
    this.running = false;
  }

  /** The full set of registered sessions: new ones are queued, the others leave the index (with anything left from a race). */
  track(sources) {
    const wanted = new Map(sources.map(source => [sourceKey(source.runtime, source.sessionId), source]));
    this.index.batch(() => {
      for (const row of this.index.db.prepare('SELECT key FROM sources').all()) {
        if (!wanted.has(row.key)) { this.index.removeRun(row.key); this.index.db.prepare('DELETE FROM sources WHERE key=?').run(row.key); }
      }
      for (const [key, source] of wanted) this.index.db.prepare(`INSERT INTO sources(key,runtime,session,path,root) VALUES(?,?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET path=excluded.path, root=excluded.root`).run(key, source.runtime, source.sessionId, source.path, source.root || '');
      for (const { run } of this.index.db.prepare('SELECT DISTINCT run FROM docs WHERE run IS NOT NULL AND run NOT IN (SELECT key FROM sources)').all()) this.index.removeRun(run);
    });
    if (this.partial && !wanted.has(this.partial.key)) this.partial = null;
    this.start();
  }

  /** Bytes indexed out of the bytes of the files in scope (0..1); a file read to its end counts as done. */
  async progress(keys) {
    let done = 0, total = 0;
    for (const row of this.#rows(keys)) {
      const size = await stat(row.path).then(info => row.path.endsWith('.jsonl.zst') && row.ino === compressedStamp(info) ? row.size : info.size, () => row.offset);
      total += size; done += row.complete && size === row.size ? size : Math.min(row.offset, size);
    }
    return total ? done / total : 1;
  }

  #rows(keys) {
    const all = this.index.db.prepare('SELECT * FROM sources').all();
    if (!keys) return all;
    const wanted = new Set(keys);
    return all.filter(row => wanted.has(row.key));
  }

  /** Background loop: one slice, then a short pause while work remains; idle once everything is read. */
  start() {
    if (this.running) return;
    this.running = true;
    const tick = async () => {
      let more = false;
      try { more = await this.step(); } catch (error) { this.log.error?.('Native session index:', error.message); }
      if (more) { const timer = this.schedule(tick, PAUSE_MS); timer?.unref?.(); } else this.running = false;
    };
    void tick();
  }

  /** Reads up to one slice of new history; returns whether more is waiting. Calls run one at a time. */
  step(budget = SLICE_BYTES) {
    const run = (this.stepping || Promise.resolve()).then(() => this.#step(budget));
    this.stepping = run.catch(() => {});
    return run;
  }

  async #step(budget) {
    let spent = 0;
    for (const row of this.#rows()) {
      if (spent >= budget) return true;
      let info;
      try { info = await safeStat(row); } catch { continue; }
      // The same file: identity holds, it did not shrink, and the start already read is unchanged (a growing file keeps it).
      const compressed = row.path.endsWith('.jsonl.zst');
      const ino = compressed ? compressedStamp(info) : `${info.dev}:${info.ino}`;
      if (compressed) {
        // Never inflate already indexed archives just to check freshness.
        if (row.complete && row.ino === ino) continue;
        try {
          const reader = await openHistory(row.path, row.session);
          try { info = await reader.stat(); } finally { await reader.close(); }
        } catch { continue; }
      }
      const [headLength, headHash] = String(row.head || '0:').split(':');
      const same = row.ino === ino && info.size >= row.offset && (await headOf(row.path, Number(headLength) || 0)) === headHash;
      let offset = row.offset;
      if (row.ino && !same) { this.index.removeRun(row.key); offset = 0; }
      // Persist only a complete line boundary. A restart can safely reread the last fragment.
      // At EOF an unfinished line waits for a real change, so it cannot starve later sessions.
      if (same && (offset >= info.size || (row.complete && row.size === info.size && row.mtime === info.mtimeMs))) continue;
      const pending = this.partial;
      const resume = same && pending?.key === row.key && pending.path === row.path && pending.start === offset
        && pending.ino === ino && info.size >= row.size && (info.size > row.size || info.mtimeMs === row.mtime) ? pending : null;
      const from = resume?.position ?? offset, to = Math.min(info.size, from + budget - spent);
      const read = await this.#read(row, from, to, resume);
      if (!read) continue;
      spent += Math.max(1, to - from);
      if (read.position < info.size && read.position > read.end) {
        this.partial = { key: row.key, path: row.path, ino, start: read.end, position: read.position, carry: read.carry, skipping: read.skipping };
      } else if (pending?.key === row.key) this.partial = null;
      const length = Math.min(4096, read.position), head = `${length}:${await headOf(row.path, length)}`;
      this.index.db.prepare('UPDATE sources SET ino=?,size=?,mtime=?,offset=?,head=?,complete=? WHERE key=?')
        .run(ino, info.size, info.mtimeMs, read.end, head, to >= info.size ? 1 : 0, row.key);
      if (to < info.size) return true;
    }
    return false;
  }

  /** Indexes complete lines between two offsets; returns where the next read starts, or null when the source left meanwhile. */
  async #read(row, from, to, resume) {
    const handle = await openHistory(row.path, row.session);
    let position = from, carry = resume?.carry ?? Buffer.alloc(0), lineStart = resume?.start ?? from, skipping = resume?.skipping ?? false;
    const tracked = () => Boolean(this.index.db.prepare('SELECT 1 FROM sources WHERE key=?').get(row.key));
    try {
      while (position < to) {
        const buffer = Buffer.alloc(Math.min(CHUNK, to - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        const data = carry.length ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
        let cursor = 0;
        const docs = [];
        for (let lf = data.indexOf(10, cursor); lf >= 0; lf = data.indexOf(10, cursor)) {
          const line = data.subarray(cursor, lf), at = lineStart;
          lineStart = position - data.length + lf + 1; cursor = lf + 1;
          if (skipping) { skipping = false; continue; }
          if (line.length && line.length <= MAX_LINE) docs.push(...messagesOf(row, line, at));
        }
        carry = data.subarray(cursor);
        // A single line larger than the limit is skipped without holding it in memory; its end is found in a later chunk.
        if (skipping || carry.length > MAX_LINE) { carry = Buffer.alloc(0); skipping = true; }
        if (docs.length) {
          if (!tracked()) return null; // removed while reading: write nothing for it
          this.index.batch(() => { for (const doc of docs) this.index.put(doc.ref, doc); });
        }
      }
    } finally { await handle.close(); }
    return tracked() ? { end: lineStart, position, carry, skipping } : null;
  }

  /**
   * Sessions whose messages contain the query, newest hit first: [{key, count, hits: [{offset, index, role, at}]}] for the
   * given keys, at most `sessions` sessions (`more` when there were others) and `perSession` hits each.
   */
  search({ query, keys, sessions = 30, perSession = 200 }) {
    if (!keys.length || !queryVariants(query).length) return { sessions: [], more: false };
    const { groups, more } = this.index.groups({ query, scopes: keys, limit: sessions });
    return {
      more,
      sessions: groups.map(group => ({ key: group.run, count: group.count,
        hits: this.index.hits({ query, scope: group.run, limit: perSession }).map(hit => ({ offset: hit.extra.offset, index: hit.extra.index, role: hit.kind, at: hit.at })) }))
    };
  }

  close() { this.index.close(); }
}

/** The file as registered: not a symlink, still inside the CLI's history folder. */
async function safeStat(row) {
  if (row.root && !inside(await realpath(row.root), await realpath(row.path))) throw new Error('History outside CLI directory');
  const handle = await open(row.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return await handle.stat(); } finally { await handle.close(); }
}

/** The user and assistant text of one history line, as the page shows it, with the ids the page uses. */
function messagesOf(row, line, offset) {
  let parsed;
  try { parsed = JSON.parse(line.toString('utf8')); } catch { return []; }
  const found = historyMessages([parsed], row.runtime), key = row.key, docs = [];
  found.forEach((message, index) => {
    if (!['user', 'assistant'].includes(message.role)) return;
    const text = message.role === 'user' ? cleanUserText(message.text) : message.text;
    if (!text?.trim()) return;
    docs.push({ ref: `${key}:${offset}:${index}`, scope: key, kind: message.role, at: message.timestamp || '', run: key, extra: { offset, index }, text });
  });
  return docs;
}

/** A hash of the first `length` bytes (at most 4 KB) of a file. */
async function headOf(path, length) {
  const handle = await openHistory(path);
  try { const buffer = Buffer.alloc(Math.min(4096, length)); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); return createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex'); }
  finally { await handle.close(); }
}

/** One message's text around the first match, for a result card (the index stores folded text only). */
export async function snippetAt(path, runtime, offset, index, query, width = 70) {
  const handle = await openHistory(path);
  try {
    // Read the line in growing pieces (most messages are short), up to the line limit.
    let size = 65536, line = null;
    while (!line) {
      const buffer = Buffer.alloc(size), { bytesRead } = await handle.read(buffer, 0, size, offset), end = buffer.subarray(0, bytesRead).indexOf(10);
      if (end >= 0 || bytesRead < size) line = buffer.subarray(0, end < 0 ? bytesRead : end);
      else if (size >= MAX_LINE) return '';
      else size *= 4;
    }
    let parsed; try { parsed = JSON.parse(line.toString('utf8')); } catch { return ''; }
    const message = historyMessages([parsed], runtime)[index];
    const text = String((message?.role === 'user' ? cleanUserText(message.text) : message?.text) || '').replace(/\s+/g, ' ').trim();
    const lower = text.toLocaleLowerCase('zh');
    const at = queryVariants(query).map(variant => lower.indexOf(variant)).find(position => position >= 0) ?? 0;
    const start = Math.max(0, at - width), stop = Math.min(text.length, at + width * 2);
    return `${start ? '…' : ''}${text.slice(start, stop)}${stop < text.length ? '…' : ''}`;
  } finally { await handle.close(); }
}

/**
 * Every registered session of this device for one runtime (independent, taken over and group sessions), as the Sessions
 * page lists them, with their history files.
 */
export async function registeredSources(runtime, { registry = [], managedSessions = [], adoptedSessions = [], env = process.env } = {}) {
  const items = [];
  for (const scope of ['all', 'group']) items.push(...(await listNativeSessions(runtime, { env, scope, limit: 5000, registry, managedSessions, adoptedSessions })).items);
  const sources = [];
  for (const item of items) {
    const sessionId = item.sessionId;
    if (!sessionId || !item.hasHistory || !item.previewAvailable) continue;
    try {
      const file = await registeredNativeHistoryFile(runtime, sessionId, { env, record: { runtime, sessionId, workspace: item.workspace } });
      if (file) sources.push({ runtime, sessionId, path: file.path, root: file.root, item });
    } catch { /* a session whose file cannot be resolved is simply not searchable */ }
  }
  return sources;
}

/** Which registered sessions a page filter covers: created (independent), group (role sessions) or all. */
export const inScope = (item, scope) => scope === 'created' ? item.origin === 'dialog' : scope === 'group' ? item.origin === 'managed' : true;
