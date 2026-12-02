import { TextIndex } from './text-index.mjs';
import { conversationIdOf } from './group-conversations.mjs';
import { stepLine } from './run-progress.mjs';

/**
 * Full-text index of group-chat history for `wb history search`, kept in its own file next to Home's database (delete it to
 * rebuild). It holds what search already covered (messages, run results, call summaries and results) and, for
 * `wb history search --steps`, what roles said and did during their turns: their messages and one line per tool step (the
 * same lines `wb discuss peers` shows). Tool output and reasoning are never indexed; key-like strings are masked.
 *
 * Record writes only note the id in a durable queue (Store record listener); a background pass indexes them in small slices.
 * Events are append-only, so a rowid cursor follows them. The first start queues every existing record and reads all events;
 * until that is done search falls back to scanning the records as before, and steps answer "still indexing".
 * Who may see a hit is decided by the caller reading the real record through its own (review-isolating) view.
 */
const KINDS = { roomMessages: 'm', runs: 'r', coordinationRequests: 'q' };
const SLICE = 300;
const SKIPPED_ITEMS = new Set(['reasoning', 'userMessage', 'contextCompaction', 'tool_result']);

/** Long random-looking strings (tokens, keys) in a command or message are replaced before indexing. */
export function maskSecrets(text) {
  return String(text || '')
    .replace(/(authorization:?\s*(?:bearer|basic|token)?\s*)[^\s'"]+/gi, '$1***')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|\b(?:ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr])[-_][A-Za-z0-9_-]{10,}|\btk_[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{12,}/g, '***')
    .replace(/(?<![\w/.-])(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{24,}(?![\w/.-])/g, '***')
    .replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s'"]+/gi, '$1***');
}

export const scopeOf = (projectId, conversationId) => `${projectId}\u0000${conversationId || projectId}`;

export class HistoryIndex {
  constructor({ store, path = ':memory:', schedule = (fn, ms) => setTimeout(fn, ms), log = console } = {}) {
    Object.assign(this, { store, schedule, log });
    this.index = new TextIndex(path);
    this.runs = new Map();
    store.addRecordListener((kind, id) => { if (KINDS[kind]) this.index.mark(`${KINDS[kind]}:${id}`); });
    if (this.index.meta('records_queued') !== '1') {
      // First start: every existing record is queued once; new writes are queued by the listener from here on.
      this.index.batch(() => {
        for (const row of store.db.prepare("SELECT kind,id FROM records WHERE kind IN ('roomMessages','runs','coordinationRequests')").all()) this.index.mark(`${KINDS[row.kind]}:${row.id}`);
        this.index.meta('records_queued', '1');
      });
    }
    this.eventRow = Number(this.index.meta('event_row') || 0);
    this.lastEventRow = () => store.db.prepare('SELECT COALESCE(MAX(rowid),0) AS row FROM events').get().row;
  }

  /** Records are searchable from the index once the queue left by the first start is empty. */
  ready() { return this.index.meta('records_ready') === '1'; }
  /** Steps are searchable once the event cursor caught up; until then, how far it got (0..1). */
  stepsProgress() { const last = this.lastEventRow(); return last <= this.eventRow ? 1 : this.eventRow / last; }

  /** One slice of work; returns whether more is waiting. */
  step() {
    const refs = this.index.pending(SLICE);
    if (refs.length) this.index.batch(() => { for (const ref of refs) { this.#record(ref); this.index.done(ref); } });
    else if (!this.ready()) this.index.meta('records_ready', '1');
    const events = this.store.eventsAfterRow(this.eventRow, SLICE);
    if (events.length) this.index.batch(() => {
      for (const { row, event } of events) { this.#event(event); this.eventRow = row; }
      this.index.meta('event_row', this.eventRow);
    });
    return refs.length === SLICE || events.length === SLICE;
  }

  /** Runs in the background: busy slices back to back (yielding between them), then a check every second. */
  start() {
    const tick = () => {
      let more = false;
      try { more = this.step(); } catch (error) { this.log.error?.('History index:', error.message); }
      this.timer = more ? setImmediate(tick) : this.schedule(tick, 1000);
      this.timer?.unref?.();
    };
    tick();
    return this;
  }

  #record(ref) {
    const [prefix, ...rest] = ref.split(':'), id = rest.join(':');
    const kind = Object.keys(KINDS).find(key => KINDS[key] === prefix);
    const record = kind && this.store.get(kind, id);
    if (!record?.projectId) {
      this.index.remove(ref);
      if (kind === 'runs') { this.index.removeRun(id); this.runs.delete(id); }
      return;
    }
    const scope = scopeOf(record.projectId, conversationIdOf(record));
    if (kind === 'roomMessages') this.index.put(ref, { scope, kind: 'message', at: record.createdAt || '', text: record.text || '' });
    else if (kind === 'runs') this.index.put(ref, { scope, kind: 'result', at: record.updatedAt || record.createdAt || '', text: record.result || record.error || '' });
    else this.index.put(ref, { scope, kind: 'request', at: record.updatedAt || record.createdAt || '', text: [record.summary, record.result].filter(Boolean).join('\n') });
  }

  #runScope(runId) {
    if (!this.runs.has(runId)) {
      const run = this.store.get('runs', runId);
      if (this.runs.size > 2000) this.runs.clear();
      this.runs.set(runId, run?.projectId ? { scope: scopeOf(run.projectId, conversationIdOf(run)), roleId: run.roleId || null } : null);
    }
    return this.runs.get(runId);
  }

  /** A role's message during its turn, or one line for a tool step; final answers are already the run's result. */
  #event(event) {
    const run = event?.runId && this.#runScope(event.runId);
    if (!run) return;
    let text = '';
    if (event.type === 'message' && event.payload?.phase !== 'final_answer') text = typeof event.payload?.text === 'string' ? event.payload.text : '';
    else if (event.type === 'tool' && !SKIPPED_ITEMS.has(event.payload?.item?.type)) text = stepLine(event.payload);
    if (!text.trim()) return;
    this.index.put(`e:${event.id}`, { scope: run.scope, kind: 'step', at: event.createdAt || '', run: event.runId,
      extra: { seq: event.seq, type: event.type === 'message' ? 'message' : 'tool', roleId: run.roleId }, text: maskSecrets(text) });
  }

  /**
   * Candidates for a search in one chat: {records: [{kind, id}] or null, steps: [{eventId, runId, seq, type, at}]}. `records` is
   * null when the index cannot answer for them (first build, or more hits than it returns): the caller scans instead.
   */
  candidates({ projectId, conversationId, query, steps = false, limit = 5000 }) {
    if (!String(query || '').trim()) return null;
    const scope = scopeOf(projectId, conversationId);
    const result = { records: [], steps: [] };
    if (this.ready()) {
      const { hits, full } = this.index.search({ query, scope, kinds: ['message', 'result', 'request'], limit });
      // More hits than one read returns: the caller scans the records instead (steps still come from here).
      if (full) result.records = null;
      else for (const hit of hits) {
        const [prefix, ...rest] = hit.ref.split(':');
        result.records.push({ kind: Object.keys(KINDS).find(key => KINDS[key] === prefix), id: rest.join(':') });
      }
    } else result.records = null;
    if (steps) {
      const { hits } = this.index.search({ query, scope, kinds: ['step'], limit: 500 });
      result.steps = hits.map(hit => ({ eventId: hit.ref.slice(2), runId: hit.run, seq: hit.extra?.seq, type: hit.extra?.type, at: hit.at }));
    }
    return result;
  }
}
