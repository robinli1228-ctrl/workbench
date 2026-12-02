import { open, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { TextIndex, queryVariants } from './text-index.mjs';
import { historyMessages, registeredNativeHistoryFile, listNativeSessions } from './native-sessions.mjs';

/**
 * Full-text search of this device's registered native sessions (the ones the Sessions page lists; never other CLI history).
 * Only what the person and the CLI said is indexed: user and assistant messages, not tool calls, tool output or reasoning.
 * The index is a rebuildable file in the Worker's data directory. Each history file is read once and then only its new bytes
 * (a file that was replaced or shrank is read again); work runs in the background in bounded slices. A search lists which
 * sessions are in scope, so a session removed from Workbench drops out of the index too. Each hit carries the id the history
 * page gives that message (`<session>:<line offset>[:<index>]`), so the page can open the session at it.
 */
const SLICE_BYTES = 4 * 1024 * 1024, CHUNK = 1024 * 1024, MAX_LINE = 2 * 1024 * 1024, PAUSE_MS = 100;
const sourceKey = (runtime, sessionId) => `${runtime}:${sessionId}`;

export class NativeSessionIndex {
  constructor({ path = ':memory:', log = console, schedule = (fn, ms) => setTimeout(fn, ms) } = {}) {
    Object.assign(this, { log, schedule });
    this.index = new TextIndex(path);
    this.index.db.exec(`CREATE TABLE IF NOT EXISTS sources(key TEXT PRIMARY KEY, runtime TEXT NOT NULL, session TEXT NOT NULL, path TEXT NOT NULL,
      ino TEXT, size INTEGER NOT NULL DEFAULT 0, mtime REAL NOT NULL DEFAULT 0, offset INTEGER NOT NULL DEFAULT 0, head TEXT)`);
    this.running = false;
  }

  /**
   * The sessions in scope for some runtimes are queued; with `prune` (a search over every registered session of those
   * runtimes), sessions no longer registered leave the index.
   */
  track(runtimes, sources, { prune = false } = {}) {
    const wanted = new Map(sources.map(source => [sourceKey(source.runtime, source.sessionId), source]));
    this.index.batch(() => {
      if (prune) for (const row of this.index.db.prepare(`SELECT key,runtime FROM sources WHERE runtime IN (${runtimes.map(() => '?').join(',') || "''"})`).all(...runtimes)) {
        if (!wanted.has(row.key)) { this.index.removeRun(row.key); this.index.db.prepare('DELETE FROM sources WHERE key=?').run(row.key); }
      }
      for (const [key, source] of wanted) this.index.db.prepare(`INSERT INTO sources(key,runtime,session,path) VALUES(?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET path=excluded.path`).run(key, source.runtime, source.sessionId, source.path);
    });
    this.start();
  }

  /** Bytes indexed out of the bytes of all files in scope (0..1); 1 when nothing is waiting. */
  async progress(keys) {
    let done = 0, total = 0;
    for (const row of this.#rows(keys)) {
      const size = await stat(row.path).then(info => info.size, () => row.offset);
      total += size; done += Math.min(row.offset, size);
    }
    return total ? done / total : 1;
  }

  #rows(keys) {
    const all = this.index.db.prepare('SELECT * FROM sources').all();
    return keys ? all.filter(row => keys.includes(row.key)) : all;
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

  /**
   * Reads up to one slice of new history; returns whether more is waiting. Calls run one at a time (the background loop and a
   * search's catch-up never read the same file at once). A last line still being written waits for its end.
   */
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
      try { info = await stat(row.path); } catch { continue; }
      // The file is the same one when its identity holds and the start already read is unchanged (a growing file keeps its start).
      const ino = `${info.dev}:${info.ino}`, [headLength, headHash] = String(row.head || '0:').split(':');
      const same = row.ino === ino && info.size >= row.offset && (await headOf(row.path, Number(headLength) || 0)) === headHash;
      let offset = row.offset;
      if (row.ino && !same) { this.index.removeRun(row.key); offset = 0; }
      if (offset >= info.size && same) continue;
      const to = Math.min(info.size, offset + budget - spent), read = await this.#read(row, offset, to);
      spent += Math.max(1, to - offset);
      const length = Math.min(4096, read.end), head = `${length}:${await headOf(row.path, length)}`;
      this.index.db.prepare('UPDATE sources SET ino=?,size=?,mtime=?,offset=?,head=? WHERE key=?').run(ino, info.size, info.mtimeMs, read.end, head, row.key);
      // Stopped by the budget before the end of the file: more is waiting. Reaching the end with an unfinished line is not.
      if (to < info.size) return true;
    }
    return false;
  }

  /** Indexes complete lines between two offsets; returns where the next read starts (the start of an unfinished line). */
  async #read(row, from, to) {
    const handle = await open(row.path, 'r');
    let position = from, carry = Buffer.alloc(0), lineStart = from;
    try {
      while (position < to) {
        const buffer = Buffer.alloc(Math.min(CHUNK, to - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        let data = carry.length ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead), cursor = 0;
        const docs = [];
        for (let lf = data.indexOf(10, cursor); lf >= 0; lf = data.indexOf(10, cursor)) {
          const line = data.subarray(cursor, lf), at = lineStart;
          lineStart += lf - cursor + 1; cursor = lf + 1;
          if (line.length && line.length <= MAX_LINE) docs.push(...messagesOf(row, line, at));
        }
        carry = data.subarray(cursor);
        // A single line larger than the limit (a screenshot, a huge tool result) is skipped without holding it in memory.
        if (carry.length > MAX_LINE) { lineStart += carry.length; carry = Buffer.alloc(0); }
        if (docs.length) this.index.batch(() => { for (const doc of docs) this.index.put(doc.ref, doc); });
      }
    } finally { await handle.close(); }
    return { end: lineStart };
  }

  /**
   * Sessions whose messages contain the query, newest hit first: [{key, hits: [{id, offset, role, at}]}] limited to `keys`,
   * at most `sessions` sessions and `perSession` hits each, with the total number of hits per session.
   */
  search({ query, keys, sessions = 30, perSession = 20 }) {
    if (!keys.length || !queryVariants(query).length) return [];
    const { hits } = this.index.search({ query, scopes: keys, limit: 2000 });
    const grouped = new Map();
    for (const hit of hits) {
      const entry = grouped.get(hit.run) || { key: hit.run, count: 0, hits: [] };
      entry.count++;
      if (entry.hits.length < perSession) entry.hits.push({ offset: hit.extra.offset, index: hit.extra.index, role: hit.kind, at: hit.at });
      grouped.set(hit.run, entry);
    }
    return [...grouped.values()].slice(0, sessions);
  }

  close() { this.index.close(); }
}

/** The user and assistant messages of one history line, with the ids the history page uses for them. */
function messagesOf(row, line, offset) {
  let parsed;
  try { parsed = JSON.parse(line.toString('utf8')); } catch { return []; }
  const found = historyMessages([parsed], row.runtime), key = row.key, docs = [];
  found.forEach((message, index) => {
    if (!['user', 'assistant'].includes(message.role) || !message.text?.trim()) return;
    docs.push({ ref: `${key}:${offset}:${index}`, scope: key, kind: message.role, at: message.timestamp || '', run: key, extra: { offset, index }, text: message.text });
  });
  return docs;
}

/** A hash of the first `length` bytes (at most 4 KB) of a file. */
async function headOf(path, length) {
  const handle = await open(path, 'r');
  try { const buffer = Buffer.alloc(Math.min(4096, length)); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); return createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex'); }
  finally { await handle.close(); }
}

/** One message's text around the first match, for a result card (the index stores folded text only). */
export async function snippetAt(path, runtime, offset, index, query, width = 70) {
  const handle = await open(path, 'r');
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
    const text = String(historyMessages([parsed], runtime)[index]?.text || '').replace(/\s+/g, ' ').trim();
    const lower = text.toLocaleLowerCase('zh');
    const at = queryVariants(query).map(variant => lower.indexOf(variant)).find(position => position >= 0) ?? 0;
    const start = Math.max(0, at - width), stop = Math.min(text.length, at + width * 2);
    return `${start ? '…' : ''}${text.slice(start, stop)}${stop < text.length ? '…' : ''}`;
  } finally { await handle.close(); }
}

/**
 * The registered sessions of this device for one runtime and scope, as the Sessions page lists them, with their files.
 * `scope` is created, group or all (all = independent sessions and group sessions).
 */
export async function registeredSources(runtime, { scope = 'all', registry = [], managedSessions = [], adoptedSessions = [], env = process.env } = {}) {
  const lists = scope === 'all' ? ['all', 'group'] : [scope];
  const items = [];
  for (const listScope of lists) items.push(...(await listNativeSessions(runtime, { env, scope: listScope, limit: 5000, registry, managedSessions, adoptedSessions })).items);
  const sources = [];
  for (const item of items) {
    const sessionId = item.sessionId;
    if (!sessionId || !item.hasHistory || !item.previewAvailable) continue;
    try {
      const file = await registeredNativeHistoryFile(runtime, sessionId, { env, record: { runtime, sessionId, workspace: item.workspace } });
      if (file) sources.push({ runtime, sessionId, path: file.path, item });
    } catch { /* a session whose file cannot be resolved is simply not searchable */ }
  }
  return sources;
}
