import { renameSync, existsSync } from 'node:fs';
import { TextIndex } from './text-index.mjs';
import { conversationIdOf } from './group-conversations.mjs';
import { stepLine } from './run-progress.mjs';

/**
 * Full-text index of group-chat history for `wb history search`, kept in its own file next to Home's database. It holds what
 * search already covered (messages, run results, call summaries and results) and, for `wb history search --steps`, what roles
 * said and did during their turns: their messages and one line per tool call (all of its arguments that name a command, file
 * or query). Tool output and reasoning are never indexed; key-like strings are masked.
 *
 * Writes of records and of step/message events only note an id in a durable queue (Store record listener); a background
 * pass indexes the queue in small, time-boxed slices. The first start queues every existing record and event, in chunks.
 * A record or event that cannot be indexed is skipped, never retried forever. A damaged index file is set aside and rebuilt;
 * if even that fails, search simply scans as before. Who may see a hit is decided by the caller reading the real record
 * through its own (review-isolating) view; candidates only narrow what is read.
 */
const KINDS = { roomMessages: 'm', runs: 'r', coordinationRequests: 'q' };
const SLICE = 120, SLICE_MS = 40, PAUSE_MS = 25, IDLE_MS = 1000, QUEUE_CHUNK = 20000;
/** Longer texts are indexed in part and always checked against the real record. */
const TEXT_LIMIT = 50000;
const SKIPPED_ITEMS = new Set(['reasoning', 'userMessage', 'contextCompaction', 'tool_result']);
const prefixOf = kind => KINDS[kind];
const kindOf = prefix => Object.keys(KINDS).find(key => KINDS[key] === prefix);

/** Long random-looking strings (tokens, keys, passwords) in a command or message are replaced before indexing. */
export function maskSecrets(text) {
  return String(text || '')
    .replace(/(authorization:?\s*(?:bearer|basic|token)?\s*)[^\s'"]+/gi, '$1***')
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g, '***')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1***@')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|\b(?:ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr])[-_][A-Za-z0-9_-]{10,}|\btk_[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{12,}/g, '***')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s*[=:]\s*["']?)[^\s'",}]+/gi, '$1***')
    .replace(/(\b(?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\s)(\S+)/g, '$1***')
    .replace(/(\bsshpass\s+-p\s*)\S+/g, '$1***')
    // Generic: 24+ characters mixing upper case, lower case and digits (not hex ids, UUIDs, commit SHAs or branch names).
    // A path (it starts with / ~ . or has a plain lower-case part) is kept; a key with slashes (AWS) has only mixed-case parts.
    .replace(/(?<![\w/.~-])(?![/~.])(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[a-z])(?=[A-Za-z0-9_+/=-]*[A-Z])[A-Za-z0-9_+/=-]{24,}(?![\w.-])/g,
      value => value.includes('/') && value.split('/').some(part => /^[a-z0-9_-]+$/.test(part)) ? value : '***');
}

export const scopeOf = (projectId, conversationId) => `${projectId}\u0000${conversationId || projectId}`;

/** Opens the index file; a damaged one is renamed (kept for inspection) and a new one started. */
function openIndex(path, log) {
  try { return new TextIndex(path); }
  catch (error) {
    if (path === ':memory:' || !existsSync(path)) throw error;
    const aside = `${path}.damaged-${Date.now()}`;
    log.error?.('History index unreadable; rebuilding:', error.message);
    for (const suffix of ['', '-wal', '-shm']) { try { if (existsSync(path + suffix)) renameSync(path + suffix, aside + suffix); } catch {} }
    return new TextIndex(path);
  }
}

export class HistoryIndex {
  constructor({ store, path = ':memory:', schedule = (fn, ms) => setTimeout(fn, ms), log = console, clock = () => Date.now() } = {}) {
    Object.assign(this, { store, schedule, log, clock });
    this.runs = new Map();
    try { this.index = openIndex(path, log); }
    catch (error) { this.index = null; log.error?.('History index unavailable; search scans instead:', error.message); }
    store.addRecordListener((kind, id) => {
      if (!this.index) return;
      const prefix = kind === 'events' ? 'e' : prefixOf(kind);
      if (!prefix) return;
      try { this.index.mark(`${prefix}:${id}`); } catch (error) { this.#fail(error); }
    });
  }

  #fail(error) { this.log.error?.('History index stopped; search scans instead:', error.message); try { this.index?.close(); } catch {} this.index = null; }

  available() { return Boolean(this.index); }
  #pendingCount(events) { return this.index.db.prepare(`SELECT COUNT(*) AS n FROM pending WHERE ref ${events ? '' : 'NOT '}LIKE 'e:%'`).get().n; }

  /** Records are answered from the index once everything queued at the first start has been indexed. */
  ready() {
    if (!this.index) return false;
    if (this.index.meta('records_ready') === '1') return true;
    if (this.index.meta('records_queued') !== '1' || this.#pendingCount(false)) return false;
    this.index.meta('records_ready', '1');
    return true;
  }

  /** How much of the steps are indexed (0..1). */
  stepsProgress() {
    if (!this.index) return 0;
    if (this.index.meta('events_queued') !== '1') return 0;
    const waiting = this.#pendingCount(true), total = Number(this.index.meta('events_total') || 0);
    return waiting ? Math.max(0, 1 - waiting / Math.max(total, waiting)) : 1;
  }

  /** First start: queue existing records once, then existing step/message events in chunks (the store notes new ones). */
  #queueExisting() {
    if (this.index.meta('records_queued') !== '1') {
      this.index.batch(() => {
        for (const row of this.store.db.prepare("SELECT kind,id FROM records WHERE kind IN ('roomMessages','runs','coordinationRequests')").all()) this.index.mark(`${prefixOf(row.kind)}:${row.id}`);
        this.index.meta('records_queued', '1');
      });
      return true;
    }
    if (this.index.meta('events_queued') !== '1') {
      const after = Number(this.index.meta('queue_event_row') || 0);
      const rows = this.store.db.prepare("SELECT rowid AS row,id FROM events WHERE rowid>? AND json_extract(data,'$.type') IN ('tool','message') ORDER BY rowid LIMIT ?").all(after, QUEUE_CHUNK);
      this.index.batch(() => {
        for (const row of rows) this.index.mark(`e:${row.id}`);
        this.index.meta('events_total', Number(this.index.meta('events_total') || 0) + rows.length);
        if (rows.length < QUEUE_CHUNK) this.index.meta('events_queued', '1');
        else this.index.meta('queue_event_row', rows.at(-1).row);
      });
      return true;
    }
    return false;
  }

  /** One slice of work (bounded in count and time); returns whether more is waiting. */
  step() {
    if (!this.index) return false;
    try {
      if (this.#queueExisting()) return true;
      const refs = this.index.pending(SLICE), started = this.clock();
      let handled = 0;
      this.index.batch(() => {
        for (const ref of refs) {
          try { ref.startsWith('e:') ? this.#event(ref.slice(2)) : this.#record(ref); }
          catch (error) { this.log.error?.('History index skipped', ref, error.message); }
          this.index.done(ref); handled++;
          if (this.clock() - started > SLICE_MS) break;
        }
      });
      return handled < refs.length || refs.length === SLICE;
    } catch (error) { this.#fail(error); return false; }
  }

  /** Runs in the background: short slices with pauses that leave Home's event loop free, then a check every second. */
  start() {
    const tick = () => {
      const more = this.step();
      this.timer = this.index ? this.schedule(tick, more ? PAUSE_MS : IDLE_MS) : null;
      this.timer?.unref?.();
    };
    this.timer = this.schedule(tick, 0); this.timer?.unref?.();
    return this;
  }

  #record(ref) {
    const [prefix, ...rest] = ref.split(':'), id = rest.join(':'), kind = kindOf(prefix);
    const record = kind && this.store.get(kind, id);
    if (!record?.projectId) {
      this.index.remove(ref);
      if (kind === 'runs') { this.index.removeRun(id); this.runs.delete(id); }
      return;
    }
    const scope = scopeOf(record.projectId, conversationIdOf(record));
    const text = kind === 'roomMessages' ? record.text || '' : kind === 'runs' ? record.result || record.error || '' : [record.summary, record.result].filter(Boolean).join('\n');
    const at = kind === 'roomMessages' ? record.createdAt || '' : record.updatedAt || record.createdAt || '';
    this.index.put(ref, { scope, kind: { roomMessages: 'message', runs: 'result', coordinationRequests: 'request' }[kind], at, text: text.slice(0, TEXT_LIMIT), flag: text.length > TEXT_LIMIT });
  }

  #runScope(runId) {
    if (!this.runs.has(runId)) {
      const run = this.store.get('runs', runId);
      if (this.runs.size > 2000) this.runs.clear();
      this.runs.set(runId, run?.projectId ? { scope: scopeOf(run.projectId, conversationIdOf(run)), roleId: run.roleId || null } : null);
    }
    return this.runs.get(runId);
  }

  /**
   * A role's message during its turn, or one line for a tool call. A CLI reports one call several times (started, output so
   * far, finished): those share the call's id and so one document, which keeps the newest report.
   */
  #event(eventId) {
    const event = this.store.eventById(eventId);
    const run = event?.runId && this.#runScope(event.runId);
    if (!run) return;
    const item = event.payload?.item, isTool = event.type === 'tool';
    let text = '';
    if (event.type === 'message' && event.payload?.phase !== 'final_answer') text = typeof event.payload?.text === 'string' ? event.payload.text : '';
    else if (isTool && !SKIPPED_ITEMS.has(item?.type)) text = stepLine(event.payload, 2000);
    const ref = isTool && item?.id ? `s:${event.runId}:${item.id}` : `e:${event.id}`;
    if (!text.trim()) return;
    this.index.put(ref, { scope: run.scope, kind: 'step', at: event.createdAt || '', run: event.runId,
      extra: { seq: event.seq, type: isTool ? 'tool' : 'message', eventId: event.id, roleId: run.roleId }, text: maskSecrets(text.slice(0, TEXT_LIMIT)) });
  }

  /**
   * Candidates for a search in one chat: {records: [{kind, id}] or null, steps: [{eventId, runId, seq, type, at}], stepsFull}.
   * `records` is null when the index cannot answer for them (first build, too many hits, no index): the caller scans instead.
   * Records written but not indexed yet, and long ones indexed only in part, are always included.
   */
  candidates({ projectId, conversationId, query, steps = false, limit = 5000, from = null, to = null }) {
    if (!this.index || !String(query || '').trim()) return null;
    const scope = scopeOf(projectId, conversationId);
    const result = { records: null, steps: [], stepsFull: false };
    if (this.ready()) {
      const { hits, full } = this.index.search({ query, scope, kinds: ['message', 'result', 'request'], limit });
      if (!full) {
        const refs = new Set([...hits.map(hit => hit.ref), ...this.index.flagged(scope).map(doc => doc.ref), ...this.index.pending(5000).filter(ref => !ref.startsWith('e:'))]);
        result.records = [...refs].map(ref => { const [prefix, ...rest] = ref.split(':'); return { kind: kindOf(prefix), id: rest.join(':') }; }).filter(item => item.kind);
      }
    }
    if (steps) {
      const { hits, full } = this.index.search({ query, scope, kinds: ['step'], limit, from, to });
      result.stepsFull = full;
      result.steps = hits.map(hit => ({ eventId: hit.extra?.eventId, runId: hit.run, seq: hit.extra?.seq, type: hit.extra?.type, at: hit.at }));
    }
    return result;
  }
}
