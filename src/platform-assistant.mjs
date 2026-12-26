import { validateLocalSupervisor } from './project-setup.mjs';
import { visibleRuntimes } from './runtime-probe.mjs';
import { runtimeReportFresh } from './runtime-state.mjs';
import { permissionScopeIssue, withPermissionScope } from './role-permissions.mjs';
import { applyToQueuedWork } from './role-switch-policy.mjs';
import { GroupConversations, conversationIdOf, conversationNotes } from './group-conversations.mjs';
import { roleResponsibility } from './role-definition.mjs';
import { deviceAccessFor } from './device-access.mjs';
import { History, searchScope } from './history.mjs';
import { tr } from './i18n.mjs';
import { ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID } from './assistant-matters.mjs';

/**
 * The assistant: one role above all projects that looks things up for the user and advises, in one conversation pinned on
 * the page. It lives in a project of its own that no project list shows (systemConfig); everything a group chat has
 * (messages, attachments, questions, queue, sessions) works there unchanged. It holds the highest rights on every device.
 */
export { ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID };
export const isAssistantRun = run => run?.projectId === ASSISTANT_PROJECT_ID && run.roleSnapshot?.platformAssistant === true;

/** The CLI sessions the assistant's turns run in. */
const sessionsOf = db => new Set(db.listProject('roleSessions', ASSISTANT_PROJECT_ID).map(s => s.nativeSessionId).filter(Boolean));
const OWNED = ['runs', 'tasks', 'approvals', 'roomMessages', 'coordinationRequests', 'roleSessions', 'conversationTasks', 'scheduledJobs', 'terminalSessions', 'nativeTurns', 'nativeCatalogEntries'];
/** Whether what a share-link guest sent (path parts, query values or a JSON body) names the assistant, one of its records or its CLI session. */
export function namesAssistant(db, value) {
  const ids = new Set(), names = v => {
    if (Array.isArray(v)) return v.some(names);
    if (v && typeof v === 'object') return Object.entries(v).some(names);
    if (typeof v !== 'string') return false;
    if (v.length <= 400 && !/\s/.test(v)) for (const id of v.split(',')) if (id) ids.add(id);
    return v.includes(ASSISTANT_PROJECT_ID);
  };
  if (names(value)) return true;
  const sessions = sessionsOf(db);
  const owned = record => Boolean(record) && (record.projectId === ASSISTANT_PROJECT_ID || sessions.has(record.sessionId) || Boolean(record.runId) && db.get('runs', record.runId)?.projectId === ASSISTANT_PROJECT_ID);
  return [...ids].some(id => sessions.has(id) || OWNED.some(kind => owned(db.get(kind, id))));
}
/** What a guest is sent, without the assistant: its settings, its project, and the list entries of its project, turns and sessions. */
export function withoutAssistant(db, value, depth = 4) {
  const sessions = sessionsOf(db), runs = new Map();
  const itsRun = id => { if (!runs.has(id)) runs.set(id, db.get('runs', id)?.projectId === ASSISTANT_PROJECT_ID); return runs.get(id); };
  const hidden = v => Boolean(v) && typeof v === 'object' && (v.id === ASSISTANT_PROJECT_ID || (v.projectId ? v.projectId === ASSISTANT_PROJECT_ID : Boolean(v.runId) && itsRun(v.runId))
    || [v.id, v.sessionId, v.nativeSessionId].some(id => sessions.has(id)));
  const clean = (v, left) => {
    if (Array.isArray(v)) { const kept = v.filter(item => !hidden(item)); return left > 1 ? kept.map(item => clean(item, left - 1)) : kept; }
    if (!v || typeof v !== 'object' || !left) return v;
    // Symbols too: a page state carries the identity of its cached summaries under one.
    return Object.fromEntries(Reflect.ownKeys(v).filter(key => key !== ASSISTANT_PROJECT_ID && !(left === depth && key === 'assistant')).map(key => [key, typeof key === 'symbol' ? v[key] : clean(v[key], left - 1)]));
  };
  return clean(value, depth);
}

const LIVE_RUN = new Set(['queued', 'preparing', 'starting', 'running', 'waiting_user', 'stopping', 'reconciling']);
const SESSION_TEXT = 16000, SESSION_MESSAGE = 4000;
const one = (text, limit) => { const line = String(text || '').replace(/\s+/g, ' ').trim(); return line.length > limit ? `${line.slice(0, limit)}…` : line; };
/** Between two parts of a long read everything else on Home gets its turn. */
const rest = () => new Promise(resolve => setImmediate(resolve));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(value) {
  try { const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); if (parsed && typeof parsed === 'object') return parsed; } catch {}
  throw new Error(tr('assistant.historyUsage'));
}

/** One transcript row as the assistant reads it; tool output is left out. */
function sessionLine(row) {
  const at = row.timestamp || null, text = String(row.text || '');
  if (row.role === 'user' || row.role === 'assistant') return text ? { from: row.role, at, text: text.length > SESSION_MESSAGE ? `${text.slice(0, SESSION_MESSAGE)}…` : text } : null;
  if (row.role === 'question_call') return { from: 'assistant', at, text: `? ${one((row.questions || []).map(q => q.question).join(' / '), 600)}` };
  if (row.role === 'tool_result' && row.given) return { from: 'user', at, text: one(JSON.stringify(row.given), 600) };
  return row.role === 'tool_call' ? { from: 'tools', at, text: row.name || 'tool' } : null;
}
function countNames(text) {
  const counts = new Map(); for (const name of text.split(', ')) counts.set(name, (counts.get(name) || 0) + 1);
  return [...counts].map(([name, n]) => n > 1 ? `${name} ×${n}` : name).join(', ');
}

export class PlatformAssistant {
  /** `sessions` reads what the Sessions page reads: find(id), search(input), read(entry, cursor). */
  constructor({ db, online, projects, change, refreshRuntimes = async () => {}, historyIndex = null, sessions, tasks }) {
    Object.assign(this, { db, online, projects, change, refreshRuntimes, historyIndex, sessions, tasks });
    this.preparing = false;
  }

  role() { return this.db.get('roles', ASSISTANT_ROLE_ID) || null; }
  /** What the settings tab and the pinned entry need; null values mean it was never set up. */
  view() {
    const role = this.role(), notes = this.db.get('projects', ASSISTANT_PROJECT_ID);
    return { projectId: ASSISTANT_PROJECT_ID, roleId: ASSISTANT_ROLE_ID, configured: Boolean(role), nodeId: role?.nodeId || null, runtime: role?.runtime || null,
      model: role?.model || null, effort: role?.effort || null, rules: notes?.description || '' };
  }

  /** Every choice in settings applies at once. The first one creates the assistant; later ones move or retune it. */
  async configure(input) {
    if (this.preparing) throw new Error(tr('assistant.preparing'));
    this.preparing = true;
    try { return await this.#apply(input); } finally { this.preparing = false; }
  }
  async #apply(input) {
    const nodeId = typeof input?.nodeId === 'string' ? input.nodeId : '', runtime = String(input?.runtime || '').trim(), model = String(input?.model || '').trim(), effort = String(input?.effort || '').trim() || null;
    // A CLI not checked lately is checked now, instead of asking the user to do it.
    if (this.online(nodeId) && this.db.get('workers', nodeId)?.runtimes?.some(r => r.type === runtime) && !runtimeReportFresh(this.db.get('workers', nodeId), runtime)) await this.refreshRuntimes(nodeId);
    const worker = this.db.get('workers', nodeId);
    validateLocalSupervisor(worker, { runtime, model, effort }, this.online(nodeId));
    if (worker.capabilities?.platformAssistant !== 1) throw new Error(tr('assistant.upgradeWorker', { device: worker.name || worker.id }));
    const old = this.role();
    if (old && (old.nodeId !== nodeId || old.runtime !== runtime) && this.busy()) throw new Error(tr('assistant.busy'));
    const project = this.db.get('projects', ASSISTANT_PROJECT_ID) || this.db.createProject({ id: ASSISTANT_PROJECT_ID, name: tr('assistant.name') });
    if (!project.assistant) this.db.put('projects', { ...project, systemConfig: true, assistant: true, folderName: 'workbench-assistant' });
    if (!this.db.get('workspaces', `${ASSISTANT_PROJECT_ID}:${nodeId}`)) await this.projects.prepare(ASSISTANT_PROJECT_ID, nodeId);
    // The device may have taken a while to make the folder; the conversation may have started work meanwhile.
    if (old && (old.nodeId !== nodeId || old.runtime !== runtime) && this.busy()) throw new Error(tr('assistant.busy'));
    const scope = permissionScopeIssue(worker, runtime, 'device') ? undefined : 'device';
    const role = this.db.transaction(() => {
      const current = this.role(), now = new Date().toISOString();
      const saved = this.db.put('roles', withPermissionScope({ ...current, id: ASSISTANT_ROLE_ID, projectId: ASSISTANT_PROJECT_ID, name: current?.name || tr('assistant.name'), systemSupervisor: true, platformAssistant: true,
        nodeId, runtime, model, effort, mode: 'workspace-write', autoApprove: true, repositoryId: null, instructions: '', responsibility: '', configured: true, enabled: true, revision: (current?.revision || 0) + 1, updatedAt: now }, scope));
      this.db.put('projects', { ...this.db.get('projects', ASSISTANT_PROJECT_ID), supervisorNodeId: nodeId, supervisorRoleId: ASSISTANT_ROLE_ID });
      return current ? applyToQueuedWork(this.db, current, saved) : saved;
    });
    this.change();
    return { ...this.view(), revision: role.revision };
  }
  /** Work that has started or waits for its turn keeps its device and CLI. */
  busy() {
    return this.db.activeRuns().some(r => r.projectId === ASSISTANT_PROJECT_ID && LIVE_RUN.has(r.status))
      || this.db.chatTasks(['ready', 'in_progress']).some(t => t.projectId === ASSISTANT_PROJECT_ID);
  }
  /** The rules the user set. Memory organizing adds to them from this conversation, as with any project's notes; lines
   * added since the page read them (`base`) stay. */
  saveRules(text, base) {
    const project = this.db.get('projects', ASSISTANT_PROJECT_ID), now = project?.description || '';
    if (!project) throw new Error(tr('assistant.notConfigured'));
    if (typeof text !== 'string') throw new Error(tr('assistant.rulesTooLong'));
    const known = typeof base === 'string' && base !== now ? new Set([...base.split('\n'), ...text.split('\n')].map(line => line.trim())) : null;
    const added = known ? now.split('\n').filter(line => line.trim() && !known.has(line.trim())) : [];
    const rules = [text.trim(), ...added].filter(Boolean).join('\n');
    if (rules.length > 4000) throw new Error(tr('assistant.rulesTooLong'));
    this.db.put('projects', { ...project, description: rules, updatedAt: new Date().toISOString() });
    this.change(); return this.view();
  }

  /** The projects the assistant looks after: all but its own and other system projects. */
  #projects() { return this.db.list('projects').filter(p => !p.systemConfig); }
  #project(wanted) {
    const name = String(wanted || '').trim(), projects = this.#projects(), found = projects.find(p => p.id === name) || projects.find(p => p.name === name) || projects.find(p => p.folderName === name);
    if (!found) throw new Error(tr('wbCli.nativeHistoryProject', { projects: projects.map(p => p.name).join(', ') || '-' }));
    return found;
  }
  #chats(projectId) { return new GroupConversations(this.db).list(projectId); }
  #device(nodeId) { return this.db.get('workers', nodeId)?.name || nodeId; }

  /** wb setup catalog [NAME]: the platform now, or one project or device in full. */
  catalog(name) {
    const wanted = typeof name === 'string' ? name.trim() : '';
    if (!wanted) return this.overview();
    const worker = this.db.list('workers').find(w => w.id === wanted || w.name === wanted);
    const projects = this.#projects();
    if (worker && !projects.some(p => p.id === wanted || p.name === wanted)) return { device: this.#deviceDetail(worker) };
    return { project: this.#projectDetail(this.#project(wanted)) };
  }
  overview() {
    const runs = this.db.activeRuns().filter(r => LIVE_RUN.has(r.status)), waiting = new Set(this.db.pendingApprovals().map(a => a.runId));
    const lastAt = this.db.latestChatTimes();
    const openTasks = this.db.db.prepare("SELECT count(*) AS n FROM records WHERE kind='conversationTasks' AND json_extract(data,'$.projectId')=? AND json_extract(data,'$.conversationId')=? AND json_extract(data,'$.status') IN ('todo','in_progress')");
    const named = r => ({ role: r.roleSnapshot?.name || r.roleId, runId: r.id, since: r.startedAt || r.createdAt });
    const turns = this.db.db.prepare("SELECT json_extract(data,'$.nodeId') AS nodeId,json_extract(data,'$.runtime') AS cli,json_extract(data,'$.sessionId') AS sessionId,json_extract(data,'$.status') AS status,json_extract(data,'$.createdAt') AS since FROM records WHERE kind='nativeTurns' AND json_extract(data,'$.status') IN ('starting','running','waiting_user','stopping')").all();
    return { now: new Date().toISOString(),
      projects: this.#projects().map(p => ({ name: p.name, notes: one(p.description, 160) || undefined, roles: this.#roles(p.id).map(r => r.name),
        chats: this.#chats(p.id).map(c => {
          const live = runs.filter(r => r.projectId === p.id && conversationIdOf(r) === c.id), asking = live.filter(r => r.status === 'waiting_user' || waiting.has(r.id));
          const open = openTasks.get(p.id, c.id).n;
          return { title: c.title, lastActiveAt: lastAt.get(`${p.id}/${c.id}`) || null, ...(open ? { openTasks: open } : {}),
            ...(live.length > asking.length ? { working: live.filter(r => !asking.includes(r)).map(named) } : {}), ...(asking.length ? { waitingForUser: asking.map(named) } : {}) };
        }) })),
      devices: this.db.list('workers').map(w => ({ name: w.name || w.id, online: this.online(w.id), clis: this.#clis(w).map(({ models, ...cli }) => cli) })),
      sessions: turns.map(t => ({ title: this.sessions.find(t.sessionId)?.title || t.sessionId, id: t.sessionId, device: this.#device(t.nodeId), cli: t.cli, waitingForUser: t.status === 'waiting_user' || undefined, since: t.since })) };
  }
  #roles(projectId) {
    const project = this.db.get('projects', projectId), roles = this.db.listProject('roles', projectId).filter(r => !r.archivedAt);
    return roles.sort((a, b) => Number(b.id === project?.supervisorRoleId) - Number(a.id === project?.supervisorRoleId));
  }
  #clis(worker) {
    const left = window => window && typeof window.remainingPercent === 'number' ? { left: `${Math.round(window.remainingPercent)}%`, resetsAt: window.resetsAt } : undefined;
    return visibleRuntimes(worker.runtimes, this.db.get('workerConfigs', worker.id)?.hiddenRuntimes).map(r => ({ cli: r.type, ready: Boolean(r.available && r.supported !== false && r.authReady !== false),
      ...(r.quota ? { quota: { fiveHours: left(r.quota.fiveHour), week: left(r.quota.weekly), ...(r.quotaStale ? { old: true } : {}) } } : {}),
      models: (r.models || []).map(m => ({ id: m.id, ...(m.efforts || r.efforts ? { efforts: m.efforts || r.efforts } : {}) })) }));
  }
  #projectDetail(project) {
    const own = this.db.listProject('workspaces', project.id), repositories = this.db.listProject('repositories', project.id);
    return { name: project.name, id: project.id, notes: project.description || '', notesKeptByOrganizer: project.autoNotes !== false,
      roles: this.#roles(project.id).map(r => ({ name: r.name, id: r.id, manager: r.id === project.supervisorRoleId || undefined, enabled: r.enabled !== false, device: this.#device(r.nodeId), cli: r.runtime, model: r.model, effort: r.effort || null,
        responsibility: roleResponsibility(r) || undefined, instructions: r.systemSupervisor ? undefined : r.instructions || undefined })),
      folders: own.map(w => ({ device: this.#device(w.nodeId), path: w.localRoot })),
      repositories: repositories.map(r => ({ key: r.key, url: r.repoUrl, branch: r.baseBranch || r.branch || null })),
      access: this.db.list('workers').map(w => ({ device: w.name || w.id, ...deviceAccessFor(project, w.id) })),
      allowConcurrentWrites: project.allowConcurrentWrites === true,
      chats: this.#chats(project.id).map(c => { const notes = conversationNotes(this.db, project.id, c.id); return { title: c.title, id: c.id, ...(notes.inherit ? {} : { notes: notes.description }) }; }),
      timers: this.db.listProject('scheduledJobs', project.id).map(j => ({ id: j.id, name: j.name || one(j.text, 60), enabled: j.enabled !== false, nextRunAt: j.nextRunAt || null })) };
  }
  #deviceDetail(worker) {
    return { name: worker.name || worker.id, id: worker.id, online: this.online(worker.id), system: worker.platform || null, version: worker.version || worker.softwareVersion?.commit || null, workspaceRoot: worker.workspaceRoot || null, clis: this.#clis(worker),
      folders: this.db.list('workspaces').filter(w => w.nodeId === worker.id).map(w => ({ project: this.db.get('projects', w.projectId)?.name || w.projectId, path: w.localRoot })) };
  }

  /** wb history for the assistant: every project's chats and every registered session, read only. */
  async history(input) {
    const { action, project: projectName, chat: chatName, runId: _run, ...options } = input;
    if (action === 'tasks') return this.tasks(this.#projects(), { project: String(projectName || '').trim(), chat: String(chatName || '').trim(), status: options.status });
    if (action === 'sessions') return this.sessions.search({ query: String(options.query || '').trim(), device: options.device, cli: options.cli, limit: options.limit });
    if (action === 'search') return this.#search(projectName, chatName, options);
    if (action !== 'read') throw new Error(tr('assistant.historyUsage'));
    const id = String(options.id || '').trim(), record = this.db.get('roomMessages', id) || this.db.get('runs', id) || this.db.get('coordinationRequests', id);
    if (record) {
      const project = this.db.get('projects', record.projectId);
      return { project: project?.assistant ? tr('assistant.name') : project?.name, ...new History(this.db, { index: this.historyIndex }).read(record.projectId, { kind: 'auto', id, offset: options.offset, version: options.version, conversationId: conversationIdOf(record), ...(options.at !== undefined ? { at: options.at } : {}) }) };
    }
    const entry = this.sessions.find(id);
    if (!entry) throw new Error(tr('assistant.recordNotFound', { id }));
    return this.#readSession(entry, options.cursor);
  }
  #scopes(projectName, chatName) {
    const chosen = projectName ? [this.#project(projectName)] : this.#projects(), chat = String(chatName || '').trim(), scopes = [];
    for (const p of chosen) for (const c of this.#chats(p.id)) if (!chat || c.id === chat || c.title === chat) scopes.push({ project: p, chat: c });
    if (!scopes.length && chat) throw new Error(projectName ? tr('wbCli.nativeHistoryChat', { chats: this.#chats(chosen[0].id).map(c => c.title).join(', ') || '-' }) : tr('assistant.chatNotFound', { chat }));
    return scopes;
  }
  async #search(projectName, chatName, { query = '', cursor, limit = 30, steps, ...filters }) {
    const scopes = this.#scopes(projectName, chatName);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error(tr('history.limitMustBeIntegerFrom', { maximum: 100 }));
    if (!String(query).trim() && !steps && !cursor) return this.#latest(scopes, { limit, ...filters });
    if (scopes.length === 1) return { project: scopes[0].project.name, chat: scopes[0].chat.title, ...new History(this.db, { index: this.historyIndex }).search(scopes[0].project.id, { query, cursor, limit, steps, ...filters, conversationId: scopes[0].chat.id }) };
    if (cursor) throw new Error(tr('assistant.cursorNeedsProject'));
    // Without its index a search reads the whole history: once for all chats, not once for each.
    const lists = new Map(), db = this.db, once = Object.assign(Object.create(db), { list: kind => { if (!lists.has(kind)) lists.set(kind, db.list(kind)); return lists.get(kind); } });
    const history = new History(once, { index: this.historyIndex }), items = []; let more = false, note = null, answered = false, failure = null;
    for (const { project, chat } of scopes) {
      let found;
      await rest();
      // A role filter names a role some projects do not have; those simply have no hits. No project having it is an error.
      try { found = history.search(project.id, { query, limit, steps, ...filters, conversationId: chat.id }); answered = true; } catch (error) { if (!filters.role) throw error; failure = error; continue; }
      more ||= Boolean(found.nextCursor); note ||= found.note || null;
      for (const { projectId: _project, ...item } of found.items) items.push({ project: project.name, chat: chat.title, ...item });
    }
    if (!answered && failure) throw failure;
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { items: items.slice(0, limit), more: more || items.length > limit, ...(note ? { note } : {}) };
  }
  /** The newest messages of the chosen chats, read back from the last one Home received until there are enough. */
  async #latest(scopes, { limit, ...filters }) {
    const chats = new Map(), projects = new Map(scopes.map(({ project }) => [project.id, project])), tests = new Map(); let failure = null;
    // As with words: a role some projects do not have simply said nothing there; no project having it is an error.
    for (const id of projects.keys()) { try { tests.set(id, searchScope(this.db, id, filters)); } catch (error) { if (!filters.role) throw error; failure = error; } }
    if (!tests.size && failure) throw failure;
    for (const { project, chat } of scopes) if (tests.has(project.id)) chats.set(`${project.id}/${chat.id}`, { project: project.name, chat: chat.title });
    const since = [...tests.values()][0]?.from ?? null, only = tests.size === 1 ? [...tests.keys()][0] : null;
    const items = []; let before = Number.MAX_SAFE_INTEGER, more = false;
    while (!more) {
      const rows = this.db.receiptsBefore(before, 200, only);
      if (!rows.length) break;
      before = rows.at(-1).seq;
      for (const { message: m } of rows) {
        const at = m.createdAt || '', place = m.visibility === 'internal' ? null : chats.get(`${m.projectId}/${conversationIdOf(m)}`), test = place && tests.get(m.projectId);
        if (!place || !test.when(at) || !test.mentions(m.text) || !test.saidBy(m)) continue;
        if (items.length === limit) { more = true; break; }
        items.push({ ...place, id: m.id, ...(m.runId ? { runId: m.runId } : {}), author: m.senderName || m.sender || null, ...(m.sender === 'human' && !m.guest && !m.scheduledJobId && m.relay !== 'assistant' ? { user: true } : {}), createdAt: at, summary: one(m.text, 200) });
      }
      // Messages arrive in order of time but for a reconnecting device's; a day's margin covers those.
      if (since !== null && Date.parse(rows.at(-1).message.createdAt) < since - 86400000) break;
      await rest();
    }
    return { items, more };
  }
  /** The newest part of a session first; `cursor` continues with what came before it. Tool calls are named, not quoted. */
  async #readSession(entry, cursor) {
    const from = cursor ? decode(cursor) : {}; let at = typeof from.page === 'string' ? from.page : undefined, page = await this.sessions.read(entry, at);
    // The newest page moves on while the session grows: what was shown before may now lie a page or two further back.
    const find = () => from.before ? (page.messages || []).findIndex(m => m.id === from.before) : (page.messages || []).length;
    for (let tries = 0; find() < 0 && page.nextCursor && tries < 4; tries++) { at = page.nextCursor; page = await this.sessions.read(entry, at); }
    const rows = page.messages || [], end = find();
    if (end < 0) throw new Error(tr('assistant.sessionChanged'));
    const lines = []; let size = 0, first = end;
    for (let i = end - 1; i >= 0; i--) {
      const line = sessionLine(rows[i]);
      if (line && size && size + line.text.length > SESSION_TEXT) break;
      first = i;
      if (!line) continue;
      size += line.text.length;
      // A row of tool calls reads as one line of names.
      if (line.from === 'tools' && lines[0]?.from === 'tools') lines[0].text = `${line.text}, ${lines[0].text}`; else lines.unshift(line);
    }
    for (const line of lines) if (line.from === 'tools') line.text = countNames(line.text);
    const older = first > 0 && rows[first]?.id ? { page: at, before: rows[first].id } : page.nextCursor ? { page: page.nextCursor } : null;
    return { session: entry.title || entry.sessionId, id: entry.sessionId, device: this.#device(entry.nodeId), cli: entry.runtime, folder: entry.workspace || null, messages: lines, nextCursor: older ? encode(older) : null, ...(!lines.length && page.notice ? { note: page.notice } : {}) };
  }
}
