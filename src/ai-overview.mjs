import { conversationIdOf, GroupConversations } from './group-conversations.mjs';

/**
 * What the phone's AI overview shows: how many AI sessions are working, how many ended today, and the newest ones, both in
 * Workbench and outside it (Codex app or CLI, WorkBuddy). Nothing runs for it in the background: it is worked out when an
 * open overview asks, from the newest records only, and an ended record is read once.
 */
export const OVERVIEW_SIZE = 8;
const BATCH = 40, MOST = 800, BEYOND = 240, OUTSIDE_FRESH = 10_000, OUTSIDE_WAIT = 1500;
const LIVE = new Set(['preparing', 'starting', 'running', 'waiting_user', 'stopping']), ENDED = new Set(['succeeded', 'failed', 'interrupted']);
const FIELDS = {
  runs: { projectId: 'projectId', conversationId: 'conversationId', nodeId: 'nodeId', runtime: 'roleSnapshot.runtime', nativeRuntime: 'nativeSession.runtime', status: 'status', createdAt: 'createdAt', startedAt: 'startedAt', endedAt: 'finishedAt' },
  nativeTurns: { nodeId: 'nodeId', runtime: 'runtime', sessionId: 'sessionId', status: 'status', control: 'control', createdAt: 'createdAt', startedAt: 'startedAt', endedAt: 'endedAt' },
};
const LIVE_INDEX = { runs: 'records_active_runs', nativeTurns: 'native_turn_live' };
const sessionKey = (nodeId, runtime, sessionId) => JSON.stringify([nodeId, runtime, sessionId]);
/** A session's name as the Sessions page shows it. */
const nameOf = (title, sessionId) => String(title || '').replace(/<([a-z_-]+)\b[^>]*>[\s\S]*?(<\/\1>|$)/gi, ' ').replace(/\s+/g, ' ').trim() || String(sessionId || '').slice(0, 8);

export class AiOverview {
  constructor({ db, online, query, clock = Date.now }) { Object.assign(this, { db, online, query, clock }); this.ended = new Map(); this.outside = new Map(); }

  #fields(kind, where, ...args) {
    const names = Object.keys(FIELDS[kind]), columns = names.map(name => `json_extract(data,'$.${FIELDS[kind][name]}') AS ${name}`).join(',');
    return this.db.db.prepare(`SELECT id,${columns} FROM records ${where}`).all(...args);
  }
  #live(kind) {
    const active = kind === 'runs' ? this.db.activeRuns().map(run => ({ id: run.id, projectId: run.projectId, conversationId: run.conversationId, nodeId: run.nodeId, runtime: run.roleSnapshot?.runtime, nativeRuntime: run.nativeSession?.runtime, status: run.status, createdAt: run.createdAt, startedAt: run.startedAt }))
      : this.#fields(kind, `INDEXED BY ${LIVE_INDEX[kind]} WHERE kind='nativeTurns' AND json_extract(data,'$.status') IN ('starting','running','waiting_user','stopping')`);
    return active.filter(row => LIVE.has(row.status) && this.online(row.nodeId));
  }
  /** Ended work, newest record first, until the day and the list are both covered. Record order is creation order. */
  #recent(kind, since, enough) {
    const page = this.db.db.prepare('SELECT rowid AS seq,id FROM records WHERE kind=? AND rowid<? ORDER BY rowid DESC LIMIT ?'), rows = [], keys = new Set();
    for (let before = Number.MAX_SAFE_INTEGER, read = 0; read < MOST;) {
      const batch = page.all(kind, before, BATCH); if (!batch.length) break;
      read += batch.length; before = batch.at(-1).seq;
      let oldest = Infinity;
      for (const { id } of batch) {
        const key = `${kind}:${id}`; let row = this.ended.get(key);
        if (!row) {
          row = this.#fields(kind, 'WHERE kind=? AND id=?', kind, id)[0]; if (!row) continue;
          if (ENDED.has(row.status)) { this.ended.set(key, row); if (this.ended.size > MOST * 3) this.ended.delete(this.ended.keys().next().value); }
        }
        oldest = Math.min(oldest, Date.parse(row.createdAt) || Infinity);
        if (!ENDED.has(row.status) || !row.endedAt || row.control) continue;
        rows.push(row); keys.add(kind === 'runs' ? conversationIdOf(row) : sessionKey(row.nodeId, row.runtime, row.sessionId));
      }
      // Work created before today can end today; six hours cover it. A Home with only a few chats never has enough: it stops too.
      if (oldest < since - 6 * 3600_000 && (keys.size >= enough || read >= BEYOND)) break;
    }
    return rows;
  }

  /** Chats and Sessions-page sessions with work, one row each. */
  #workbench(since) {
    const found = new Map(), projects = new Map(this.db.list('projects').map(p => [p.id, p])), chats = new Map(), catalog = this.db.list('nativeCatalogEntries');
    const chatOf = (projectId, conversationId) => {
      const project = projects.get(projectId); if (!project) return null;
      if (project.assistant) return { title: project.name };
      if (project.systemConfig) return null;
      if (!chats.has(projectId)) chats.set(projectId, new GroupConversations(this.db).list(projectId));
      const chat = chats.get(projectId).find(c => c.id === conversationId); return chat ? { title: chat.title || project.name } : null;
    };
    const sessions = new Map(catalog.filter(e => e.sessionId).map(e => [sessionKey(e.nodeId, e.runtime, e.sessionId), { id: `session:${e.id}`, title: nameOf(e.title, e.sessionId) }]));
    // A session that switched CLI goes on as one conversation; a role's session belongs to its chat.
    for (const c of this.db.list('nativeConversations')) for (const s of c.segments || []) sessions.set(sessionKey(c.nodeId, s.runtime, s.sessionId), { id: `conversation:${c.id}`, title: nameOf(c.title, s.sessionId) });
    let roles = null;
    const roleChat = key => { roles ||= new Map(this.db.list('roleSessions').filter(s => s.nativeSessionId && !s.historyClearedAt).map(s => [sessionKey(s.nodeId, s.runtime, s.nativeSessionId), s])); return roles.get(key); };
    const place = (kind, row) => {
      if (kind === 'runs') { const id = conversationIdOf(row), chat = chatOf(row.projectId, id); return chat && { id: `chat:${id}`, title: chat.title }; }
      const key = sessionKey(row.nodeId, row.runtime, row.sessionId), own = sessions.get(key); if (own) return own;
      const role = roleChat(key), id = role && (role.groupConversationId || role.projectId), chat = role && chatOf(role.projectId, id);
      if (chat) return { id: `chat:${id}`, title: chat.title };
      const loose = { id: `session:${key}`, title: '' }; sessions.set(key, loose); return loose;
    };
    const add = (kind, row, live) => {
      const at = place(kind, row); if (!at) return;
      const item = found.get(at.id) || { id: at.id, title: at.title, app: 'workbench', via: [], state: 'done', startedAt: null, endedAt: null }, runtime = row.nativeRuntime || row.runtime;
      if (live) {
        // Working wins over waiting for an answer, as in the lists; the time counts from the earliest work still going.
        const started = row.startedAt || row.createdAt || null;
        if (item.state === 'done') Object.assign(item, { state: row.status === 'waiting_user' ? 'waiting' : 'running', via: [], startedAt: started });
        else { if (row.status !== 'waiting_user') item.state = 'running'; if (started && (!item.startedAt || started < item.startedAt)) item.startedAt = started; }
        if (runtime && !item.via.includes(runtime)) item.via.push(runtime);
      } else if (!item.endedAt || row.endedAt > item.endedAt) { item.endedAt = row.endedAt; if (item.state === 'done') item.via = runtime ? [runtime] : []; }
      found.set(at.id, item);
    };
    for (const kind of ['runs', 'nativeTurns']) {
      for (const row of this.#live(kind)) add(kind, row, true);
      for (const row of this.#recent(kind, since, OVERVIEW_SIZE)) add(kind, row, false);
    }
    // A session's file on the device may tell more than its page turns, e.g. work done in it from a terminal.
    return { found, places: new Map([...sessions].map(([key, at]) => { const [nodeId, , id] = JSON.parse(key); return [`${nodeId}/${id}`, at]; })) };
  }

  /** Each online device answers for itself. A slow one does not hold the page up: its answer is there at the next read. */
  async #outside(since) {
    const now = this.clock(), nodes = this.db.list('workers').filter(w => w.capabilities?.outsideSessions === 1), here = nodes.filter(w => this.online(w.id));
    await Promise.all(here.map(({ id }) => {
      const kept = this.outside.get(id) || { at: 0, items: [], asking: null }; this.outside.set(id, kept);
      if (!kept.asking && now - kept.at >= OUTSIDE_FRESH) kept.asking = Promise.resolve().then(() => this.query({ nodeId: id }, 'outside_sessions', { since, limit: OVERVIEW_SIZE }, 30_000)) // throws at once for a device with a stalled disk
        .then(result => { kept.items = Array.isArray(result?.items) ? result.items : []; }, () => {}).finally(() => { kept.at = this.clock(); kept.asking = null; });
      if (!kept.asking) return null;
      return new Promise(done => { const timer = setTimeout(done, OUTSIDE_WAIT); kept.asking.then(() => { clearTimeout(timer); done(); }); });
    }));
    // What ended on a device that sleeps now has still ended; whether anything works there is unknown.
    return nodes.flatMap(({ id }) => (this.outside.get(id)?.items || []).filter(item => item.endedAt || here.some(w => w.id === id)).map(item => ({ nodeId: id, ...item })));
  }

  async read() {
    const day = new Date(this.clock()); day.setHours(0, 0, 0, 0); const since = day.getTime();
    const outside = await this.#outside(since), { found, places } = this.#workbench(since);
    for (const { nodeId, id, app, title, startedAt, endedAt } of outside) {
      const key = `${nodeId}/${id}`, at = places.get(key), known = at && found.get(at.id), state = endedAt ? 'done' : 'running';
      if (!known) { found.set(at?.id || key, { id: at?.id || key, title: at?.title || title, ...(at ? { app: 'workbench', via: ['codex'] } : { app, via: [] }), state, startedAt, endedAt }); continue; }
      known.title ||= title;
      // Workbench knows best when its own turn ended; only a newer one, e.g. from a terminal, makes the session work again.
      if (known.state === 'done' && !endedAt) { if (startedAt && startedAt > (known.endedAt || '')) Object.assign(known, { state, startedAt }); }
      else if (endedAt && endedAt > (known.endedAt || '')) known.endedAt = endedAt;
    }
    // A session deleted in Workbench leaves its turns behind: ended and known to no one, it is not shown.
    const time = value => Date.parse(value || '') || 0, busy = item => item.state !== 'done', items = [...found.values()].filter(item => item.title || busy(item));
    for (const item of items) item.title ||= item.id.slice(-10, -2);
    // Working first, the newest start on top; then what ended, the latest on top.
    items.sort((a, b) => busy(b) - busy(a) || (busy(a) ? time(b.startedAt) - time(a.startedAt) : time(b.endedAt) - time(a.endedAt)));
    return { now: new Date(this.clock()).toISOString(), running: items.filter(busy).length, doneToday: items.filter(item => !busy(item) && time(item.endedAt) >= since).length, items: items.slice(0, OVERVIEW_SIZE) };
  }
}
