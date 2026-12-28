import { createHash, randomUUID } from 'node:crypto';
import { tr } from './i18n.mjs';
import { GroupConversations, conversationIdOf, conversationRole } from './group-conversations.mjs';
import { DEVICE_ACCESS_LEVELS, deviceAccessFor, normalizeDeviceAccess } from './device-access.mjs';
import OpenCC from 'opencc-js';
import { roleResponsibility } from './role-definition.mjs';
import { nativeTurnRows } from './native-turns.mjs';
import { originOf, pageScript, relayId, timerView } from './assistant-matters.mjs';

/**
 * What the assistant does for the user in other chats and sessions, and the settings it changes when the user says so.
 *
 * It names things the way the user does (project, chat, role, device by name) and then sends the very request the page
 * would send (`api`), so every check, queue and refresh of the page applies unchanged. Only the user's words in this
 * conversation reach it: the caller has checked that a person started the turn.
 */
const simplified = OpenCC.Converter({ from: 't', to: 'cn' });
/** Names and rules match in either Chinese script: the CLI reads and writes the other one. */
const fold = value => simplified(String(value || '').trim().toLowerCase());
const same = (a, b) => fold(a) === fold(b);
const seg = encodeURIComponent;

export class AssistantActions {
  /** `api(method, path, body)` is a request of the page to this Home; `post` and `postSession` carry words with `relay`; `show(place)` has an open page go to a chat or session; `settle(nodeId)` asks a device whether its started CLIs have ended. */
  constructor({ db, api, findSession, sessionModel = async () => null, post, postSession, show = async () => false, settle = async () => {}, startWait = 60000, reports, assistant, now = () => new Date() }) { Object.assign(this, { db, api, findSession, sessionModel, post, postSession, show, settle, startWait, reports, assistant, now, starting: {} }); }

  // --- Names -----------------------------------------------------------------------------------------------------------
  /** By id or name, else by a part of the name only one of them has; never by a part for what cannot be undone (`exact`). */
  #one(kind, items, wanted, label, exact = false) {
    const name = String(wanted ?? '').trim(), found = items.filter(item => item.id === name || same(label(item), name)), close = found.length || !name || exact ? found : items.filter(item => fold(label(item)).includes(fold(name)));
    if (close.length === 1) return close[0];
    const shown = (close.length ? close : items).slice(0, 30), twice = item => shown.filter(other => same(label(other), label(item))).length > 1;
    throw new Error(tr(close.length ? 'assistantActions.several' : 'assistantActions.unknown', { kind: tr(`assistantActions.${kind}`), name: name || '-', names: shown.map(item => twice(item) ? `${label(item)} (${item.id})` : label(item)).join(', ') || '-' }));
  }
  #project(name) { return this.#one('project', this.db.list('projects').filter(p => !p.systemConfig), name, p => p.name); }
  #chat(project, name) {
    const chats = new GroupConversations(this.db).list(project.id);
    if (String(name ?? '').trim()) return this.#one('chat', chats, name, c => c.title);
    if (chats.length === 1) return chats[0];
    throw new Error(tr('assistantActions.whichChat', { project: project.name, names: chats.map(c => c.title).join(', ') }));
  }
  #roles(project) { return this.db.listProject('roles', project.id).filter(r => !r.archivedAt); }
  #role(project, name, exact = false) {
    const roles = this.#roles(project), manager = roles.find(r => r.id === project.supervisorRoleId);
    if (manager && [tr('assistantActions.manager'), 'manager', 'supervisor'].some(word => same(word, name))) return manager;
    return this.#one('role', roles, name, r => r.name, exact);
  }
  #device(name) { return this.#one('device', this.db.list('workers'), name, w => w.name || w.id); }
  #session(id) {
    const entry = this.findSession(String(id || '').trim());
    if (!entry?.sessionId) throw new Error(tr('assistantActions.unknownSession', { id: String(id || '-') }));
    return entry;
  }

  // --- Words and turns -------------------------------------------------------------------------------------------------
  /** wb call beyond the numbered items: a message, a stop, or taking a message back. `own` marks the assistant's own words. */
  async call(run, { project: projectName, chat: chatName, role: roleName, session: sessionId, text, own = false, now = false, stop = false, withdraw }) {
    if (withdraw) return this.#withdraw(String(withdraw));
    if (stop) return sessionId ? this.#stopSession(this.#session(sessionId)) : this.#stopChat(this.#project(projectName), chatName, roleName);
    const words = await pageScript(String(text || '').trim()), relay = own ? 'assistant' : 'user';
    if (!words || words.length > 12000) throw new Error(tr('assistantActions.callUsage'));
    if (sessionId) {
      const entry = this.#session(sessionId);
      const turn = await this.postSession(entry, { clientTurnId: relayId(this.db, [run.id, entry.sessionId, relay, words]), text: own ? `${tr('assistantActions.ownPrefix')}\n${words}` : words, relay });
      const late = now && turn?.status === 'waiting' ? await this.#try(() => this.api('POST', `/api/native-sessions/${seg(entry.nodeId)}/turns/${seg(turn.id)}/steer`, {})) : null;
      return { sent: true, to: entry.title || entry.sessionId, id: `session:${turn?.id}`, state: turn?.status === 'waiting' && (!now || late) ? 'waits for the running reply' : 'started', ...(late ? { note: late } : {}) };
    }
    const project = this.#project(projectName), chat = this.#chat(project, chatName), role = roleName ? this.#role(project, roleName) : null;
    const message = this.post(project.id, { clientMessageId: relayId(this.db, [run.id, chat.id, role?.id || '', relay, words]), conversationId: chat.id, text: words, targetRoleId: role?.id || null, relay });
    const tasks = (message.taskIds || []).map(id => this.db.get('tasks', id)).filter(Boolean), late = [];
    if (now) for (const task of tasks) if (this.db.get('tasks', task.id)?.status === 'ready' && this.#running(project.id, chat.id, task.roleId).length)
      late.push(await this.#try(() => this.api('POST', `/api/projects/${seg(project.id)}/tasks/${seg(task.id)}/steer`, { commandId: `assistant-${randomUUID()}`, conversationId: chat.id })));
    const note = tasks.length ? late.filter(Boolean).join('; ') : 'stored in the chat, no role took it';
    return { sent: true, id: message.id, to: [project.name, chat.title !== project.name && chat.title].filter(Boolean).join(' \u00b7 '), roles: tasks.map(t => t.roleSnapshot?.name).filter(Boolean), ...(note ? { note } : {}) };
  }
  /** What is sent stays sent: why it only waits in the queue, or null. */
  async #try(work) { try { await work(); return null; } catch (error) { return `queued, not put into the running turn: ${error.message}`; } }
  /** Every turn that has not ended, also one the device has not taken yet or cannot be asked about now. */
  #running(projectId, chatId, roleId = null) { return this.db.activeRuns().filter(r => r.projectId === projectId && conversationIdOf(r) === chatId && !r.stopRequested && (!roleId || r.roleId === roleId)); }
  #waiting(projectId, chatId, roleId = null) { return this.db.chatTasks(['ready']).filter(t => t.projectId === projectId && conversationIdOf(t) === chatId && !t.currentRunId && (!roleId || t.roleId === roleId)); }
  async #stopChat(project, chatName, roleName) {
    const chats = new GroupConversations(this.db).list(project.id), role = roleName ? this.#role(project, roleName) : null;
    // Without a name, the only chat that works is the one meant.
    const busy = chats.filter(c => this.#running(project.id, c.id, role?.id).length || this.#waiting(project.id, c.id, role?.id).length);
    const chat = String(chatName ?? '').trim() || busy.length !== 1 ? busy.length || chatName ? this.#chat(project, chatName) : null : busy[0];
    if (!chat) return this.#stopped([]);
    return this.#stopWork(() => this.#running(project.id, chat.id, role?.id), this.#waiting(project.id, chat.id, role?.id));
  }
  /** Everything one numbered item still runs or has queued. */
  async stopItem(matter) {
    const root = matter.id.startsWith('work:') ? matter.id.slice(5) : null, { projectId, conversationId } = matter.place;
    if (matter.place.sessionId) return this.#stopSession({ ...matter.place, title: matter.where });
    const mine = record => !root || originOf(this.db, record)?.id === root;
    return this.#stopWork(() => this.#running(projectId, conversationId).filter(r => matter.card ? r.id === this.db.get('approvals', matter.card.id)?.runId : mine(r)), matter.card ? [] : this.#waiting(projectId, conversationId).filter(mine));
  }
  #stopped(stopped) { return { stopped, ...(stopped.length ? {} : { note: 'nothing runs there' }) }; }
  async #stopWork(running, tasks) {
    const stopped = [], since = at => Math.max(0, Math.round((this.now().getTime() - Date.parse(at)) / 60000));
    // Queued work first, or a role would take the next message the moment its turn ends. What started meanwhile is running then.
    for (const task of tasks) { try { await this.api('POST', `/api/tasks/${seg(task.id)}/cancel`, {}); stopped.push({ role: task.roleSnapshot?.name || task.roleId, was: 'queued' }); } catch { /* It started, or it is gone. */ } }
    for (const run of running()) { await this.api('POST', `/api/runs/${seg(run.id)}/stop`, { commandId: `assistant-stop-${run.id}` }); stopped.push({ role: run.roleSnapshot?.name || run.roleId, was: 'running', minutes: since(run.startedAt || run.createdAt) }); }
    return this.#stopped(stopped);
  }
  async #stopSession({ nodeId, runtime, sessionId, title }) {
    const place = { nodeId, runtime, sessionId }, name = title || sessionId, stopped = [], turn = (id, action) => this.api('POST', `/api/native-sessions/${seg(nodeId)}/turns/${seg(id)}/${action}`, {});
    for (const waiting of nativeTurnRows(this.db, { ...place, limit: 200 }).filter(t => t.status === 'waiting')) { try { await turn(waiting.id, 'withdraw'); stopped.push({ session: name, was: 'queued' }); } catch { /* It is part of the running reply, which stops below. */ } }
    for (const active of nativeTurnRows(this.db, { ...place, active: true, limit: 20 }).filter(t => t.status !== 'stopping')) { await turn(active.id, 'stop'); stopped.push({ session: name, was: 'running', since: active.createdAt }); }
    return this.#stopped(stopped);
  }
  async #withdraw(id) {
    if (id.startsWith('session:')) {
      const turn = this.db.get('nativeTurns', id.slice(8)); if (!turn?.relay) throw new Error(tr('assistantActions.notMine', { id }));
      if (turn.status !== 'waiting') throw new Error(tr('assistantActions.started'));
      await this.api('POST', `/api/native-sessions/${seg(turn.nodeId)}/turns/${seg(turn.id)}/withdraw`, {}); return { withdrawn: true };
    }
    const message = this.db.get('roomMessages', id); if (!message?.relay) throw new Error(tr('assistantActions.notMine', { id }));
    const tasks = () => (message.taskIds || []).map(taskId => this.db.get('tasks', taskId)).filter(Boolean), began = () => tasks().filter(t => t.status !== 'cancelled' && (t.currentRunId || t.status !== 'ready'));
    if (began().length && began().length === tasks().length) throw new Error(tr('assistantActions.started'));
    for (const task of tasks()) if (task.status === 'ready' && !task.currentRunId) { try { await this.api('POST', `/api/tasks/${seg(task.id)}/cancel`, {}); } catch { /* It started; named below. */ } }
    const left = tasks().filter(t => t.status !== 'cancelled').map(t => t.roleSnapshot?.name || t.roleId);
    if (left.length) return { withdrawn: false, note: `taken back except from ${left.join(', ')}, who had started; send a correction there or stop it` };
    this.db.put('roomMessages', { ...this.db.get('roomMessages', id), withdrawn: true });
    return { withdrawn: true, note: tasks().length ? 'the message stays in the chat, nobody works on it' : 'no role had taken it' };
  }

  // --- Settings --------------------------------------------------------------------------------------------------------
  /** wb setup set: one thing by name with the fields to change; answers with what each was and is. */
  async set(input, run) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(tr('assistantActions.setUsage'));
    const { project, chat, role, timer, session, ...change } = input;
    if (!Object.keys(change).length) throw new Error(tr('assistantActions.setUsage'));
    // A new session may be kept in a project's folder.
    if ([role, timer, session].filter(value => value !== undefined).length > 1 || session !== undefined && (project !== undefined && change.create !== true || chat !== undefined) || timer !== undefined && chat !== undefined && change.create !== true) throw new Error(tr('assistantActions.oneTarget'));
    if (['open', 'create'].some(key => change[key] !== undefined && change[key] !== true)) throw new Error(tr('assistantActions.setUsage'));
    for (const key of ['name', 'title', 'notes', 'instructions', 'responsibility', 'rule']) if (typeof change[key] === 'string') change[key] = await pageScript(change[key]);
    const allowed = names => { const extra = Object.keys(change).filter(key => !names.includes(key)); if (extra.length) throw new Error(tr('assistantActions.unknownField', { fields: extra.join(', '), names: names.join(', ') })); };
    if (session !== undefined && change.create) { allowed(['create', 'device', 'cli', 'model', 'effort', 'folder', 'text', 'open']); return this.#createSession(run, await this.#title(session, 120), project === undefined ? null : this.#project(project), change); }
    if (session !== undefined && change.open) { allowed(['open']); const entry = this.#session(session); return { session: entry.title || entry.sessionId, ...await this.#open(this.#sessionPlace(entry)) }; }
    if (session !== undefined) { allowed(['title', 'model', 'effort', 'fast', 'access']); return this.#setSession(this.#session(session), change); }
    if (project === undefined) { allowed(['rule', 'remove', 'tell']); return this.#setOwn(change); }
    if (change.create && role === undefined && timer === undefined && chat === undefined) { allowed(['create', 'device', 'cli', 'model', 'effort', 'permission', 'folder', 'notes', 'text', 'open']); return this.#createProject(run, await this.#title(project, 80), change); }
    const owner = this.#project(project);
    if (role !== undefined && change.create) { allowed(['create', 'device', 'cli', 'model', 'effort', 'permission', 'instructions', 'responsibility']); return this.#createRole(owner, await pageScript(role), change); }
    if (role !== undefined) { allowed(['model', 'effort', 'fast', 'device', 'permission', 'enabled', 'name', 'instructions', 'responsibility', 'archive', 'inherit']); return this.#setRole(owner, chat, this.#role(owner, role, change.archive !== undefined), change); }
    if (timer !== undefined) {
      const words = ['for', 'text', 'type', 'time', 'timezone', 'weekday', 'intervalMinutes', 'onceAt'];
      if (change.create) { allowed(['create', ...words]); return this.#createTimer(owner, chat, await this.#title(timer, 80), change); }
      allowed(['name', ...words, 'enabled', 'delete', 'run']); return this.#setTimer(owner, timer, change);
    }
    if (chat !== undefined && change.create) { allowed(['create', 'text', 'open']); return this.#createChat(run, owner, await this.#title(chat, 80), change); }
    if (change.open) { allowed(['open']); const target = this.#chat(owner, chat); return { project: owner.name, chat: target.title, ...await this.#open({ projectId: owner.id, conversationId: target.id }) }; }
    if (chat !== undefined) { allowed(['title', 'notes', 'followup']); return this.#setChat(owner, this.#chat(owner, chat), change); }
    allowed(['name', 'notes', 'access', 'followup', 'concurrentWrites']); return this.#setProject(owner, change);
  }
  // --- Opening and creating --------------------------------------------------------------------------------------------
  async #open(place) { return await this.show(place) ? { opened: true } : { opened: false, note: 'no page of the user is open' }; }
  #sessionPlace(entry) { return { nodeId: entry.nodeId, runtime: entry.runtime, sessionId: entry.sessionId || null, entryId: entry.id || null }; }
  async #title(value, longest) {
    const title = String(await pageScript(String(value ?? ''))).trim();
    if (!title || title.length > longest) throw new Error(tr('assistantActions.titleUsage', { longest }));
    return title;
  }
  /** What one turn makes keeps its id, so the same request again finds it instead of making a second one; an attempt that is `spent` leaves its id behind. */
  #madeId(run, parts, spent = () => false) {
    for (let n = 0; ; n++) {
      const hash = createHash('sha256').update([run.id, ...parts, n].join('\0')).digest('hex'), id = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
      if (!spent(id)) return id;
    }
  }
  /** The device and CLI for something new: signed in there, with a model it has. */
  #cli({ device, cli, model, effort }, needsModel) {
    if (!String(device ?? '').trim() || !String(cli ?? '').trim() || needsModel && !String(model ?? '').trim()) throw new Error(tr(needsModel ? 'assistantActions.createNeedsModel' : 'assistantActions.createNeeds'));
    const worker = this.#device(device), name = worker.name || worker.id, runtimes = (worker.runtimes || []).filter(r => r.supported !== false), runtime = runtimes.find(r => r.type === cli), models = runtime?.models || [];
    if (!runtime?.available) throw new Error(tr('assistantActions.cliUnavailable', { cli: String(cli), device: name, reason: runtime?.reason ? ` (${runtime.reason})` : '', names: runtimes.filter(r => r.available).map(r => r.type).join(', ') || '-' }));
    if (model !== undefined && !models.some(m => m.id === model)) throw new Error(tr('assistantActions.unknownModel', { cli, device: name, model: String(model), names: models.map(m => m.id).join(', ') || '-' }));
    return { worker, name, effort: model === undefined ? effort : this.#effort(worker.id, cli, model, { model, effort }, null) };
  }
  #unused(kind, items, name, label) { if (items.some(item => same(label(item), name))) throw new Error(tr('assistantActions.exists', { kind: tr(`assistantActions.${kind}`), name })); }
  /** A project with its folder and its manager, whose first chat has the project's name. */
  async #createProject(run, name, { cli, model, permission, folder, notes, text, open, ...change }) {
    const { worker, name: device, effort } = this.#cli({ ...change, cli, model }, true), scopes = worker.capabilities?.permissionScopes?.[cli] || [];
    if (folder && worker.capabilities?.localFolderSelection !== 1) throw new Error(tr('assistantActions.folderOnComputer', { device }));
    const id = this.#madeId(run, ['project', name], made => ['cancelled', 'pending_cleanup'].includes(this.db.get('folderPreparations', `${worker.id}:${made}`)?.status)), others = this.db.list('projects').filter(p => p.id !== id);
    this.#unused('project', others.filter(p => !p.systemConfig), name, p => p.name);
    const folderName = [String(folder || '').split('/').filter(Boolean).at(-1), name].find(value => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value || '') && !others.some(p => p.folderName === value));
    // Home answers a repeated request with the project it made, and refuses one that asks for something else under its id.
    await this.api('POST', '/api/projects', { requestId: id, name, description: notes || '', ...(folderName ? { folderName } : {}), ...(folder ? { localRoot: folder } : {}),
      supervisor: { nodeId: worker.id, runtime: cli, model, effort, permissionScope: permission || (scopes.includes('project') ? 'project' : scopes[0]) } });
    return { created: true, project: name, folder: this.db.get('workspaces', `${id}:${worker.id}`)?.localRoot || null, ...await this.#begin(run, { projectId: id, conversationId: id }, text, open) };
  }
  async #createChat(run, project, title, { text, open }) {
    const id = this.#madeId(run, ['chat', project.id, title]);
    this.#unused('chat', new GroupConversations(this.db).list(project.id).filter(c => c.id !== id), title, c => c.title);
    await this.api('POST', `/api/projects/${seg(project.id)}/conversations`, { requestId: id, sourceConversationId: project.id, title });
    return { created: true, project: project.name, chat: title, ...await this.#begin(run, { projectId: project.id, conversationId: id }, text, open) };
  }
  /** Shows the new chat and posts its first message. */
  async #begin(run, place, text, open) {
    const opened = open ? { opened: (await this.#open(place)).opened } : {};
    return { ...opened, ...(text === undefined ? {} : { message: await this.#left(() => this.call(run, { project: place.projectId, chat: place.conversationId, text })) }) };
  }
  /** What was made stays made when its first message is refused. */
  async #left(work) { try { return await work(); } catch (error) { return { sent: false, note: error.message }; } }
  /**
   * A session on the Sessions page, made as its dialog does: a folder, then the CLI started once without a window. That
   * first turn is a greeting; only when it has ended does the session take its model and the first message.
   */
  async #createSession(run, title, project, { cli, model, folder, text, open, ...change }) {
    const until = Date.now() + this.startWait, { worker, name: device, effort } = this.#cli({ ...change, cli, model }, false), made = () => this.db.get('nativeCatalogEntries', id);
    // A start that came to nothing: the CLI ended without a session, or the device was lost while it was being prepared.
    const id = this.#madeId(run, ['session', worker.id, cli, project?.id || '', folder || '', title], entryId => { const entry = this.db.get('nativeCatalogEntries', entryId); return Boolean(entry) && entry.status !== 'draft' && !this.#claimed(entryId) && (!entry.sessionId || entry.status === 'preparing'); });
    if (!made() || made().status === 'draft') await (this.starting[id] ||= this.#startSession(worker, id, { cli, title, project, folder }).finally(() => { delete this.starting[id]; }));
    const opened = open ? { opened: (await this.#open(this.#sessionPlace(made()))).opened } : {}, answer = more => ({ created: true, session: made().sessionId || id, title, device, cli, folder: made().workspace, ...opened, ...more });
    const wants = { ...(model === undefined ? {} : { model }), ...(effort === undefined || effort === null ? {} : { effort }) };
    if (text === undefined && !Object.keys(wants).length) return answer();
    const state = await this.#started(worker.id, id, until), rest = [...Object.keys(wants), ...(text === undefined ? [] : ['first message'])].join(', ');
    if (state === 'failed') throw new Error(tr('assistantActions.sessionNotStarted', { cli, device }));
    if (state === 'starting') return answer({ sent: false, note: `its CLI is still starting; not done yet: ${rest}. Give this same command again in a minute, it goes on with this session` });
    const now = this.#sessionSettings(made()), left = Object.fromEntries(Object.entries(wants).filter(([field, value]) => now[field] !== value));
    if (Object.keys(left).length) {
      const failed = await this.#left(async () => { const set = await this.#setSession(this.#session(id), left); return set.failed ? { sent: false, note: Object.entries(set.failed).map(pair => pair.join(': ')).join('; ') } : null; });
      // The words wait for the model the user chose.
      if (failed) return answer(failed);
    }
    return answer({ ...wants, ...(text === undefined ? {} : { message: await this.#left(() => this.call(run, { session: made().sessionId, text })) }) });
  }
  async #startSession(worker, entryId, { cli, title, project, folder }) {
    const operationId = randomUUID(), base = `/api/native-sessions/${seg(worker.id)}`, workspace = this.db.get('nativeCatalogEntries', entryId)?.workspace || folder || (await this.api('POST', `${base}/default-folder`, project ? { projectId: project.id, name: title } : {})).path;
    await this.api('POST', `${base}/terminal`, { operationId, entryId, runtime: cli, sessionId: null, title, workspace, allowAll: false, useLocalSshKey: true });
    try { await this.api('POST', `${base}/terminal`, { action: 'start', operationId }); }
    catch (error) { await this.api('POST', `${base}/terminal`, { action: 'release', operationId }).catch(() => {}); throw error; }
  }
  #claimed(entryId) { return this.db.list('terminalSessions').some(s => s.catalogEntryId === entryId && !['released', 'cancelled'].includes(s.status)); }
  async #started(nodeId, id, until) {
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (;;) {
      if (!this.#claimed(id)) return this.db.get('nativeCatalogEntries', id)?.sessionId ? 'ready' : 'failed';
      if (Date.now() >= until) return 'starting';
      await pause(1000); await Promise.race([this.settle(nodeId), pause(5000)]);
    }
  }

  /** Saves one after the other, as the page does. What is saved stays when a later one is refused, and the answer names both. */
  async #save(before, after, steps) {
    const failed = {}, given = steps.filter(([, work]) => work);
    for (const [field, work] of given) { try { await work(); } catch (error) { failed[field] = error.message; delete before[field]; delete after[field]; } }
    const reasons = Object.entries(failed);
    if (reasons.length && reasons.length === given.length) throw new Error(reasons.length === 1 ? reasons[0][1] : reasons.map(([field, reason]) => `${field}: ${reason}`).join('; '));
    return { ...this.#changes(before, after), ...(reasons.length ? { failed, note: 'what stands under changed is saved, what stands under failed is not' } : {}) };
  }
  #changes(before, after) {
    const changed = {}; for (const key of Object.keys(after)) if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) changed[key] = { from: before[key] ?? null, to: after[key] ?? null };
    return Object.keys(changed).length ? { changed } : { changed: {}, note: 'it was already so' };
  }
  #access(owner, access) {
    if (!access || typeof access !== 'object' || Array.isArray(access) || !Object.keys(access).length) throw new Error(tr('assistantActions.accessUsage', { levels: DEVICE_ACCESS_LEVELS.join(', ') }));
    const next = { ...normalizeDeviceAccess(owner.deviceAccess) }, before = {}, after = {};
    for (const [name, levels] of Object.entries(access)) {
      const worker = this.#device(name), label = worker.name || worker.id, now = deviceAccessFor(owner, worker.id);
      if (!levels || typeof levels !== 'object' || !Object.keys(levels).length || Object.entries(levels).some(([key, level]) => !['read', 'write'].includes(key) || !DEVICE_ACCESS_LEVELS.includes(level))) throw new Error(tr('assistantActions.accessUsage', { levels: DEVICE_ACCESS_LEVELS.join(', ') }));
      before[label] = now; after[label] = next[worker.id] = { ...now, ...levels };
    }
    return { next, before, after };
  }
  async #setProject(project, { name, notes, access, followup, concurrentWrites }) {
    const before = {}, after = {}, base = `/api/projects/${seg(project.id)}`, levels = access === undefined ? null : this.#access(project, access), chat = followup === undefined ? null : this.#chat(project);
    return { project: project.name, ...await this.#save(before, after, [
      ['name', name !== undefined && (async () => { await this.api('POST', base, { name }); before.name = project.name; after.name = this.db.get('projects', project.id).name; })],
      ['notes', notes !== undefined && (async () => { await this.api('POST', base, { name: this.db.get('projects', project.id).name, description: notes }); before.notes = project.description || ''; after.notes = this.db.get('projects', project.id).description; })],
      ['access', levels && (async () => { await this.api('POST', `${base}/device-access`, { deviceAccess: levels.next }); before.access = levels.before; after.access = levels.after; })],
      ['concurrentWrites', concurrentWrites !== undefined && (async () => { await this.api('POST', `${base}/concurrent-writes`, { enabled: concurrentWrites }); before.concurrentWrites = project.allowConcurrentWrites === true; after.concurrentWrites = this.db.get('projects', project.id).allowConcurrentWrites === true; })],
      ['followup', chat && (() => this.#followup(project, chat, followup, before, after))]]) };
  }
  /** `followup`: minutes of silence before the manager is reminded, or false. */
  async #followup(project, chat, value, before, after) {
    if (typeof value !== 'number' && typeof value !== 'boolean') throw new Error(tr('assistantActions.followupUsage'));
    const path = `/api/projects/${seg(project.id)}/proactive-followup`, now = await this.api('GET', `${path}?conversationId=${seg(chat.id)}`);
    const saved = await this.api('POST', path, { conversationId: chat.id, revision: now.revision, enabled: value !== false, silenceMinutes: typeof value === 'number' ? value : now.silenceMinutes });
    before.followup = now.enabled ? now.silenceMinutes : false; after.followup = saved.enabled ? saved.silenceMinutes : false;
  }
  async #setChat(project, chat, { title, notes, followup }) {
    const path = `/api/projects/${seg(project.id)}/conversations/${seg(chat.id)}/settings`, before = {}, after = {}, own = title !== undefined || notes !== undefined;
    return { project: project.name, chat: chat.title, ...await this.#save(before, after, [
      [title !== undefined && notes !== undefined ? 'title, notes' : title !== undefined ? 'title' : 'notes', own && (async () => {
        const now = await this.api('GET', path);
        // `notes: null` follows the project's notes again.
        const saved = await this.api('PUT', path, { revision: now.revision, title: title ?? now.title, autoNotes: now.autoNotes, inherit: notes === undefined ? now.inherit : notes === null, ...(notes === undefined ? now.inherit ? {} : { description: now.description } : notes === null ? {} : { description: notes }) });
        if (title !== undefined) { before.title = now.title; after.title = saved.title; }
        if (notes !== undefined) { before.notes = now.inherit ? null : now.description; after.notes = saved.inherit ? null : saved.description; }
      })],
      ['followup', followup !== undefined && (() => this.#followup(project, chat, followup, before, after))]]) };
  }
  #roleView(role, chatId = null) {
    const shown = chatId ? conversationRole(this.db, chatId, role) : role, worker = this.db.get('workers', role.nodeId);
    return { name: role.name, device: worker?.name || role.nodeId, cli: role.runtime, model: shown.model, effort: shown.effort || null, permission: role.permissionScope || null, enabled: role.enabled !== false, instructions: role.instructions || '', responsibility: roleResponsibility(role) || '' };
  }
  async #setRole(project, chatName, role, change) {
    const base = `/api/projects/${seg(project.id)}`, manager = role.id === project.supervisorRoleId;
    if (change.archive !== undefined) {
      if (change.archive !== true || Object.keys(change).length > 1 || chatName !== undefined) throw new Error(tr('assistantActions.archiveAlone'));
      await this.api('POST', `${base}/roles/${seg(role.id)}/archive`, {}); return { project: project.name, role: role.name, changed: { archived: { from: false, to: true } } };
    }
    if (chatName !== undefined || change.fast !== undefined || change.inherit !== undefined) return this.#setChatRole(project, this.#chatRoleFields(chatName, change, project), role, change, base);
    if (manager) { const extra = Object.keys(change).filter(key => !['model', 'effort', 'device', 'permission'].includes(key)); if (extra.length) throw new Error(tr('assistantActions.managerFields', { fields: extra.join(', ') })); }
    const was = this.#roleView(role), { instructions, responsibility, ...rest } = change, runtime = role.runtime, nodeId = change.device === undefined ? role.nodeId : this.#device(change.device).id, moved = nodeId !== role.nodeId;
    if (moved && change.model === undefined && !this.#models(nodeId, runtime).some(m => m.id === role.model)) throw new Error(tr('assistantActions.pickModel', { names: this.#models(nodeId, runtime).map(m => m.id).join(', ') || '-' }));
    const model = change.model ?? role.model, effort = this.#effort(nodeId, runtime, model, change, role.effort || null, moved);
    // On another device the role keeps its rights; where that device has no such level the user has to name one.
    const scopes = this.db.get('workers', nodeId)?.capabilities?.permissionScopes?.[runtime] || [];
    if (moved && role.permissionScope && !change.permission && !scopes.includes(role.permissionScope)) throw new Error(tr('assistantActions.permissionElsewhere', { scope: role.permissionScope, names: scopes.join(', ') || '-' }));
    const scope = change.permission || role.permissionScope, permissionScope = scope ? { permissionScope: scope } : {}, shown = () => this.#roleView(this.db.get('roles', role.id)), before = {}, after = {};
    const done = fields => { const now = shown(); for (const field of fields) { before[field] = was[field]; after[field] = now[field]; } };
    const words = Object.keys({ ...(instructions === undefined ? {} : { instructions }), ...(responsibility === undefined ? {} : { responsibility }) });
    const saved = await this.#save(before, after, [
      // What a role is told to do can be changed while its device is away.
      [words.join(', '), words.length && (async () => { await this.api('PATCH', `${base}/roles/${seg(role.id)}/definition`, { revision: role.revision || 1, ...(instructions === undefined ? {} : { instructions }), ...(responsibility === undefined ? {} : { responsibility }) }); done(words); })],
      [Object.keys(rest).join(', '), Object.keys(rest).length && (async () => {
        const config = manager ? this.db.get('supervisorConfigs', `${project.id}:${nodeId}`) : null, now = this.db.get('roles', role.id);
        if (manager) await this.api('PUT', `${base}/supervisors/${seg(nodeId)}`, { ...(config ? { revision: config.revision } : {}), enabled: true, runtime, model, effort: effort || '', ...permissionScope });
        else await this.api('POST', `${base}/roles`, { ...now, revision: now.revision || 1, name: change.name ?? now.name, nodeId, runtime, model, effort, enabled: change.enabled ?? now.enabled, instructions: now.instructions ?? '', ...permissionScope });
        done(['name', 'device', 'model', 'effort', 'permission', 'enabled']);
      })]]);
    // A chat with a model of its own for this role does not follow the change.
    const now = shown(), kept = change.model === undefined && change.effort === undefined ? [] : new GroupConversations(this.db).list(project.id).filter(chat => { const own = this.#roleView(this.db.get('roles', role.id), chat.id); return own.model !== now.model || own.effort !== now.effort; }).map(chat => chat.title);
    return { project: project.name, role: now.name, ...saved, ...(kept.length ? { keptIn: kept } : {}) };
  }
  /** Model, effort and fast replies of this one chat; everything else belongs to the role in every chat. */
  #chatRoleFields(chatName, change, project) {
    const only = Object.keys(change).filter(key => !['model', 'effort', 'fast', 'inherit'].includes(key)); if (only.length) throw new Error(tr('assistantActions.chatFields', { fields: only.join(', ') }));
    return this.#chat(project, chatName);
  }
  async #setChatRole(project, chat, role, change, base) {
    const path = `${base}/conversations/${seg(chat.id)}`, view = () => this.#roleView(this.db.get('roles', role.id), chat.id), was = view(), before = {}, after = {}, model = change.model ?? was.model;
    const fast = () => this.db.listProject('conversationRoleFast', project.id).some(f => f.conversationId === chat.id && f.roleId === role.id && f.nodeId === role.nodeId && f.runtime === role.runtime && f.fast);
    const choice = change.inherit === true ? { inherit: true } : change.model === undefined && change.effort === undefined ? null : { nodeId: role.nodeId, runtime: role.runtime, model, effort: this.#effort(role.nodeId, role.runtime, model, change, was.effort) };
    return { project: project.name, chat: chat.title, role: role.name, ...await this.#save(before, after, [
      ['model', choice && (async () => { await this.api('PUT', `${path}/roles/${seg(role.id)}/model`, choice); const now = view(); Object.assign(before, { model: was.model, effort: was.effort }); Object.assign(after, { model: now.model, effort: now.effort }); })],
      ['fast', change.fast !== undefined && (async () => { const old = fast(); await this.api('PUT', `${path}/fast`, { roleIds: [role.id], fast: change.fast }); before.fast = old; after.fast = fast(); })]]) };
  }
  #models(nodeId, runtime) { return this.db.get('workers', nodeId)?.runtimes?.find(r => r.type === runtime)?.models || []; }
  /** The effort named, if the model has it; without one the role's own stays as long as the model has it. */
  #effort(nodeId, runtime, model, change, own, moved = false) {
    if (change.effort === undefined && change.model === undefined && !moved) return own;
    const cli = this.db.get('workers', nodeId)?.runtimes?.find(r => r.type === runtime), efforts = cli?.models?.find(m => m.id === model)?.efforts || cli?.efforts || [];
    if (change.effort === undefined) return efforts.includes(own) ? own : null;
    if (change.effort && !efforts.includes(change.effort)) throw new Error(tr('assistantActions.unknownEffort', { model, effort: String(change.effort), names: efforts.join(', ') || '-' }));
    return change.effort || null;
  }
  async #createRole(project, name, { device, cli, model, effort, permission, instructions = '', responsibility = '' }) {
    const worker = this.#device(device), scopes = worker.capabilities?.permissionScopes?.[cli] || [];
    // The narrowest rights that device has for the CLI, unless the user named others.
    await this.api('POST', `/api/projects/${seg(project.id)}/roles`, { name, nodeId: worker.id, runtime: cli, model, effort: this.#effort(worker.id, cli, model, { model, effort }, null), enabled: true, permissionScope: permission || (scopes.includes('project') ? 'project' : scopes[0]), instructions, responsibility });
    const role = this.db.listProject('roles', project.id).find(r => !r.archivedAt && r.name === String(name).trim());
    return { project: project.name, created: role ? this.#roleView(role) : name };
  }
  /** A scheduled job for a role of the project, its manager unless the user named another. */
  async #createTimer(project, chatName, name, { create: _create, for: role, text, ...schedule }) {
    const chat = this.#chat(project, chatName), jobs = () => this.db.listProject('scheduledJobs', project.id).filter(j => conversationIdOf(j) === chat.id);
    this.#unused('timer', jobs(), name, j => j.name);
    await this.api('POST', `/api/projects/${seg(project.id)}/scheduled-jobs`, { conversationId: chat.id, name, description: await pageScript(text), roleId: role === undefined ? project.supervisorRoleId : this.#role(project, role).id, schedule });
    return { project: project.name, chat: chat.title, created: timerView(this.db, jobs().find(j => j.name === name)) };
  }
  async #changeTimer(project, job, { name = job.name, for: role, text, ...schedule }) {
    const before = timerView(this.db, job);
    await this.api('POST', `/api/projects/${seg(project.id)}/scheduled-jobs`, { id: job.id, revision: job.revision, conversationId: conversationIdOf(job), name, description: text === undefined ? job.description : await pageScript(text),
      roleId: role === undefined ? job.roleId : this.#role(project, role).id, jobType: job.jobType, schedule: { ...job.schedule, ...schedule } });
    return { project: project.name, timer: job.name, ...this.#changes(before, timerView(this.db, this.db.get('scheduledJobs', job.id))) };
  }
  async #setTimer(project, id, change) {
    const orders = ['enabled', 'delete', 'run'].filter(key => change[key] !== undefined);
    if (!orders.length) return this.#changeTimer(project, this.#one('timer', this.db.listProject('scheduledJobs', project.id), id, j => j.name || j.id), change);
    if (Object.keys(change).length !== 1) throw new Error(tr('assistantActions.setUsage'));
    const { enabled, delete: remove, run } = change, job = this.#one('timer', this.db.listProject('scheduledJobs', project.id), id, j => j.name || j.id, remove !== undefined), base = `/api/projects/${seg(project.id)}/scheduled-jobs/${seg(job.id)}`, target = { conversationId: conversationIdOf(job), revision: job.revision };
    if (remove === true) { await this.api('POST', `${base}/delete`, target); return { project: project.name, timer: job.name || job.id, deleted: true }; }
    if (run === true) { await this.api('POST', `${base}/run`, target); return { project: project.name, timer: job.name || job.id, started: true }; }
    if (typeof enabled !== 'boolean') throw new Error(tr('assistantActions.setUsage'));
    await this.api('POST', `${base}/toggle`, { ...target, enabled });
    return { project: project.name, timer: job.name || job.id, ...this.#changes({ enabled: job.enabled !== false }, { enabled: this.db.get('scheduledJobs', job.id)?.enabled !== false }) };
  }
  async #setSession(entry, { title, model, effort, fast, access }) {
    const base = `/api/native-sessions/${seg(entry.nodeId)}`, place = { nodeId: entry.nodeId, runtime: entry.runtime, sessionId: entry.sessionId }, { nodeId: _node, ...key } = place, before = {}, after = {}, own = this.db.get('nativeCatalogEntries', entry.id || '');
    const settings = () => this.#sessionSettings(entry);
    const levels = access === undefined ? null : this.#access(own || {}, access);
    const save = (field, value, more = {}) => async () => { const old = settings()[field] ?? null; await this.api('POST', `${base}/settings`, { ...key, [field]: value, ...more }); before[field] = old; after[field] = settings()[field] ?? null; };
    return { session: entry.title || entry.sessionId, ...await this.#save(before, after, [
      ['title', title !== undefined && (async () => { await this.api('POST', `${base}/title`, { ...key, entryId: own?.id, title }); before.title = entry.title; after.title = this.db.get('nativeCatalogEntries', own?.id || '')?.title || title; })],
      ['access', levels && (async () => { await this.api('POST', `${base}/device-access`, { entryId: own?.id, deviceAccess: levels.next }); before.access = levels.before; after.access = levels.after; })],
      ['model', model !== undefined && save('model', model)],
      // Fast replies depend on the model; a session that never chose one runs the model its transcript names.
      ['fast', fast !== undefined && (async () => save('fast', fast, settings().model ? {} : { model: await this.sessionModel(entry).catch(() => null) })())],
      // A live Claude is told its new model in a turn of its own; the effort can be set when that has ended.
      ['effort', effort !== undefined && (async () => { if (model !== undefined) await this.#idle(place); await save('effort', effort)(); })]]) };
  }
  #sessionSettings({ nodeId, runtime, sessionId }) { return this.db.db.prepare("SELECT data FROM records WHERE kind='nativeSessionSettings' AND json_extract(data,'$.nodeId')=? AND json_extract(data,'$.runtime')=? AND json_extract(data,'$.sessionId')=?").all(nodeId, runtime, sessionId).map(r => JSON.parse(r.data))[0] || {}; }
  async #idle(place) { for (let i = 0; i < 60 && nativeTurnRows(this.db, { ...place, active: true, limit: 1 }).length; i++) await new Promise(resolve => setTimeout(resolve, 500)); }
  /** The assistant's own page: a rule the user states ("you decide these from now on"), and what it tells by itself. */
  #setOwn({ rule, remove, tell }) {
    if (tell !== undefined) { if (rule !== undefined) throw new Error(tr('assistantActions.setUsage')); const before = this.reports.tell(); return { assistant: true, ...this.#changes(before, this.reports.saveTell(tell)) }; }
    const text = String(rule || '').trim().replace(/\s*\n\s*/g, ' '), old = this.assistant.view().rules || '', lines = old.split('\n');
    if (!text) throw new Error(tr('assistantActions.setUsage'));
    const bare = line => line.replace(/^\s*[-*\u00b7]\s*/, '').trim();
    if (remove === true) {
      const exact = lines.filter(line => same(bare(line), text)), hits = exact.length ? exact : lines.filter(line => bare(line) && fold(bare(line)).includes(fold(text)));
      if (hits.length !== 1) throw new Error(tr('assistantActions.ruleNotFound', { rules: old || '-' }));
      this.assistant.saveRules(lines.filter(line => line !== hits[0]).join('\n').trim(), old); return { removed: bare(hits[0]) };
    }
    if (lines.some(line => same(bare(line), text))) return { rule: text, note: 'it was already so' };
    this.assistant.saveRules(`${old.trim()}${old.trim() ? '\n' : ''}- ${text}`, old); return { rule: text, added: true };
  }
}
