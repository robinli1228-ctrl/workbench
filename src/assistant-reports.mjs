import { createHash, randomUUID } from 'node:crypto';
import { tr } from './i18n.mjs';
import { conversationIdOf } from './group-conversations.mjs';
import { cliUnavailable } from './cli-availability.mjs';
import { reservedTerminalSlots } from './device-capacity.mjs';
import { plainLine } from './push-notifications.mjs';
import { ATTACHMENT_COUNT } from './attachments.mjs';
import { ASSISTANT_PROJECT_ID, ASSISTANT_ROLE_ID, FILE_NOTICE, MATTERS, continuedRun, joinedByUser, nothingToTell, originOf, pageScript, relayId, timedRuns } from './assistant-matters.mjs';

/**
 * What the assistant tells the user without being asked, and how an answer finds its way back.
 *
 * The unit is one item, not one turn: an instruction the user gave with every turn it caused, one page turn of a CLI
 * session, or one question that waits for the user. Home sorts them by rule (Home's own arrival order, no patrol): a
 * question goes out at once in a fixed form; work that took long or was given through WeChat is told when nothing of it
 * runs any more; short work waits for the next message or the daily summary; a chat the user has open, a turn somebody
 * stopped and replies between roles are left out. Only the wording of finished work is the assistant's: one turn in its own
 * conversation, started by an internal message, for everything that is due.
 *
 * Every text is a message of the assistant's conversation first and goes to WeChat from there, so the page and the phone
 * show the same conversation. What WeChat does not take goes out as a phone notification and again when the user writes.
 */
const STATE = 'assistantReports';
const MERGE_MS = 8000, IMAGE_MS = 10000, SETTLE_MS = 20000, REPORT_WAIT_MS = 600000, DECIDE_MS = 90000, KEEP = 300, KEEP_MS = 7 * 86400000, RESEND_MS = 2 * 86400000;
const REPORT_ITEMS = 12, SUMMARY_ITEMS = 20, OPEN = ['new', 'waiting', 'deciding', 'open', 'due', 'held', 'reporting'];
const ITEM_TEXT = 2500, REPORT_TEXT = 14000;
export const TELL_MINUTES = Object.freeze([0, 5, 10, 30, 60]);
const DEFAULT_TELL = Object.freeze({ answers: true, failures: true, minutes: 10, summary: '21:00' });
const LETTERS = 'ABCDEFGH', CIRCLED = '\u2460\u2461\u2462\u2463\u2464\u2465\u2466\u2467\u2468\u2469\u246a\u246b\u246c\u246d\u246e\u246f\u2470\u2471\u2472\u2473';

/** 1 to 20 as one character; the user types them as plain digits. */
export const mark = number => CIRCLED[number - 1] || `(${number})`;
const digits = text => text.replace(/[\u2460-\u2473]/g, c => String(CIRCLED.indexOf(c) + 1));

/**
 * An answer a rule can take: options by letter, with or without the item's number ("A", "4A", "4 A B", "4A 5C").
 * Anything else, also a letter with more words, is for the assistant to understand.
 */
export function parseChoices(text) {
  const source = digits(String(text || '')).replace(/[\s\u3000]+/g, ' ').trim().replace(/[\u3002.!\uff01]+$/, '');
  if (!source || source.length > 60) return null;
  const item = /(?:^|[ ,\uff0c;\uff1b\u3001]+)(?:(\d{1,2}) ?[.\u3001:\uff1a)\uff09]? ?)?(?:\u9009 ?)?([A-Ha-h](?:[ ,\u3001\uff0c]?[A-Ha-h])*)(?=$|[ ,\uff0c;\uff1b\u3001])/gy;
  const found = []; let end = 0;
  for (let match; (match = item.exec(source)); end = item.lastIndex) found.push({ number: match[1] ? Number(match[1]) : null, letters: match[2].toUpperCase().replace(/[^A-H]/g, '') });
  // Letters written together are an answer in capitals only: "bad" and "add" are words.
  if (/[A-Ha-h]{2}/.test(source) && /[a-h]/.test(source)) return null;
  if (end !== source.length || !found.length || found.length > 1 && found.some(answer => !answer.number)) return null;
  return found;
}

/** Markdown as WeChat shows text: no marks, tables and links readable. */
export function wechatText(markdown) {
  let code = false;
  return String(markdown || '').split('\n').map(line => {
    if (/^\s*(```|~~~)/.test(line)) { code = !code; return null; }
    if (code) return line;
    if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line)) return null;
    if (/^\s*\|.*\|\s*$/.test(line)) line = line.trim().slice(1, -1).split('|').map(cell => cell.trim()).filter(Boolean).join(' \uff5c ');
    return line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^(\s*)[-*+]\s+/, '$1\u00b7 ').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, label, url) => /^https?:/i.test(url) && label !== url ? `${label} ${url}` : label)
      .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2').replace(/`([^`]+)`/g, '$1');
  }).filter(line => line !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const local = date => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
const day = date => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
/** The beginning and the end of a long text: a conclusion stands in one of them. */
const ends = (text, limit) => text.length <= limit ? text : `${text.slice(0, Math.floor(limit * 0.6))}\n…\n${text.slice(-Math.floor(limit * 0.4))}`;
const minutesBetween = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60000));

export class AssistantReports {
  /**
   * `channel` is the WeChat conversation; `watched(place)` and `notify(item)` are the phone notifications'; `answers` holds
   * how each kind of question is answered (run, approval, session); `post` and `sendToSession` carry the user's words on.
   */
  constructor({ db, rooms, channel, online, watched = () => false, notify = () => {}, sessionTitle = () => null, sessionQuestions = () => [], answers = {}, sendToSession = async () => {}, stopItem = async () => {}, rules = () => '', saveMedia = async () => [],
    change = () => {}, schedule = () => {}, now = () => new Date(), log = console }) {
    Object.assign(this, { db, rooms, channel, online, watched, notify, sessionTitle, sessionQuestions, answers, sendToSession, stopItem, rules, saveMedia, change, schedule, now, log });
    this.origins = new Map(); this.sending = null; this.going = null; this.items = null; this.broken = false;
    // From the first moment on: a reply that comes before the first tick is news too.
    if (!db.get(STATE, 'state')) db.put(STATE, this.#state());
  }

  // --- Settings and state ----------------------------------------------------------------------------------------------
  tell() { return { ...DEFAULT_TELL, ...this.db.get(STATE, 'tell')?.value }; }
  saveTell(input) {
    const value = { ...this.tell(), ...input };
    if (Object.keys(input || {}).some(key => !Object.hasOwn(DEFAULT_TELL, key)) || typeof value.answers !== 'boolean' || typeof value.failures !== 'boolean' || !TELL_MINUTES.includes(value.minutes)
      || !(value.summary === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(value.summary))) throw new Error(tr('assistantReports.tellInvalid'));
    const moved = value.summary !== this.tell().summary; this.db.put(STATE, { id: 'tell', value });
    if (moved) this.db.put(STATE, { ...this.#state(), summaryDay: this.#summaryStart() });
    this.change(); return value;
  }
  /** Reports go out while WeChat is bound; without it the phone notifications tell everything themselves. */
  active() { return Boolean(this.channel.view().bound && this.db.get('roles', ASSISTANT_ROLE_ID)); }
  #state() { return this.db.get(STATE, 'state') || { id: 'state', seq: this.db.latestReceiptSeq(), number: 0, summaryDay: this.#summaryStart(), outbox: [] }; }
  /** Beginning in the evening does not send that evening's summary at once. */
  #summaryStart() { const now = this.now(), { summary } = this.tell(); return summary && local(now) >= summary ? day(now) : ''; }
  #matters() { return this.items ||= new Map(this.db.list(MATTERS).map(m => [m.id, m])); }
  #put(matter) { this.#matters().set(matter.id, matter); this.db.put(MATTERS, matter); return matter; }
  #prune() {
    const old = this.now().getTime() - KEEP_MS, done = [...this.#matters().values()].filter(m => m.status === 'held' || !OPEN.includes(m.status)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    done.forEach((m, index) => { if (index >= KEEP || Date.parse(m.at) < old) { this.#matters().delete(m.id); this.db.remove(MATTERS, m.id); } });
  }
  /** Numbers run from 1 to 20 and start over, past those whose question is still open or whose report is being written. */
  #number(state) {
    const used = new Set([...this.#matters().values()].filter(m => ['waiting', 'deciding', 'reporting'].includes(m.status) || m.status === 'new' && m.decideAt).map(m => m.number));
    let next = state.number;
    for (let i = 0; i < 20; i++) { next = next % 20 + 1; if (!used.has(next)) break; }
    if (used.has(next)) for (next = 21; used.has(next);) next++;
    state.number = next > 20 ? state.number : next; return next;
  }
  #where(place) {
    if (place.sessionId) return this.sessionTitle(place.nodeId, place.runtime, place.sessionId) || this.db.get('workers', place.nodeId)?.name || place.nodeId;
    const project = this.db.get('projects', place.projectId), chat = place.conversationId !== place.projectId ? this.db.get('groupConversations', place.conversationId)?.title : null;
    return [project?.name, chat !== project?.name && chat].filter(Boolean).join(' \u00b7 ') || place.projectId;
  }

  // --- What happened ---------------------------------------------------------------------------------------------------
  /** Every few seconds, next to the phone notifications: reads what arrived since the last time and sends what is due. */
  tick() {
    if (this.channel.view().ready === false) return;
    const kept = this.#pictures(); if (kept && this.active() && this.now().getTime() - Date.parse(kept.at) >= IMAGE_MS) this.#handPictures();
    const state = this.#state(), before = JSON.stringify(state); let left = [];
    try {
      this.db.transaction(() => {
        if (this.active()) {
          for (const { seq, message } of this.db.receiptsSince(state.seq, 200)) {
            state.seq = seq;
            try { this.#arrived(state, message); } catch (error) { this.#fault(error); }
          }
          this.#questions(state); this.#settle(); this.#report(state); this.#prune();
        } else left = this.#retire(state);
        if (JSON.stringify(state) !== before || !this.db.get(STATE, 'state')) this.db.put(STATE, state);
      });
      this.broken = false;
    } catch (error) { this.items = null; this.broken = true; throw error; }  // What the database took back must not live on here.
    if (this.active()) void this.#send();
    else for (const item of left) void this.#toPhone(item).catch(error => this.#fault(error));
  }
  /**
   * Without WeChat nothing waits to be told; a question still open is asked anew when it is bound again. Returns the messages
   * that had not gone out: they were left to WeChat, so the phone has not heard of them. #drain sees to the one it is sending.
   */
  #retire(state) {
    const left = state.outbox.filter(item => !item.failed && !item.boundAt && item.id !== this.going);
    for (const m of [...this.#matters().values()]) if (OPEN.includes(m.status)) { this.#matters().delete(m.id); this.db.remove(MATTERS, m.id); }
    if (this.#pictures()) this.db.remove(STATE, 'pictures');
    // Kept, so that the same words once more in that turn do not count as sent; #entry takes out what arrives after all.
    if (state.outbox.length) state.unsent = [...state.unsent || [], ...state.outbox.map(item => item.id)].slice(-30);
    Object.assign(state, { seq: this.db.latestReceiptSeq(), summaryDay: this.#summaryStart(), outbox: [] });
    return left;
  }
  #fault(error) { this.log.error?.(tr('wechat.log', { reason: error.message })); }

  #arrived(state, m) {
    if (!m?.projectId || m.visibility === 'internal') return;
    if (m.projectId === ASSISTANT_PROJECT_ID) return this.#ownReply(state, m);
    if (this.db.get('projects', m.projectId)?.systemConfig) return;
    const place = { projectId: m.projectId, conversationId: conversationIdOf(m) };
    if (m.sender === 'human' && !m.scheduledJobId && !m.guest && !m.relay) return this.#wrote(place, m.createdAt);
    if (m.sender !== 'agent' || m.id !== `result-${m.runId}`) return;
    const run = this.db.get('runs', m.runId), origin = this.#origin('runs', run); if (!origin) return;
    const id = `work:${origin.id}`, old = this.#matters().get(id), again = old && !['open', 'due', 'held', 'reporting'].includes(old.status);
    const last = { messageId: m.id, runId: run.id, status: run.status, role: m.senderName || '', at: m.createdAt };
    // One of several roles the user wrote to failed: what the others bring does not cover it, only its own next success.
    const { [run.roleId]: _over, ...failures } = !again && old?.failures || {};
    if (run.status === 'failed' && this.db.get('tasks', run.taskId)?.sourceMessageId === origin.id) failures[run.roleId] = last;
    this.#put({ ...old, id, kind: 'work', place, where: this.#where(place), title: plainLine(origin.text, 120), relayed: Boolean(origin.relay), ...(origin.relay === 'assistant' ? { retried: true } : {}), startedAt: !old || again ? again ? run.createdAt : origin.createdAt : old.startedAt,
      last, failures, also: null, status: 'open', at: this.now().toISOString() });
  }
  /** The user wrote there: they saw what had ended before. */
  #wrote(place, at) {
    for (const m of this.#matters().values()) {
      if (this.#same(m.place, place) && ['open', 'held', 'due'].includes(m.status) && String(m.last?.at || '') <= String(at)) this.#put({ ...m, status: 'seen' });
    }
  }
  #same(a, b) { return a.sessionId ? a.sessionId === b.sessionId && a.nodeId === b.nodeId && a.runtime === b.runtime : a.projectId === b.projectId && a.conversationId === b.conversationId; }
  /** A page turn of a CLI session started or ended. */
  sessionTurn({ id, nodeId, runtime, sessionId, status, control, error, text, prompt, createdAt, endedAt, relay, guest }) {
    if (control || guest || !this.active()) return;
    if (this.db.listProject('roleSessions', ASSISTANT_PROJECT_ID).some(s => s.nativeSessionId === sessionId)) return;
    const place = { nodeId, runtime, sessionId }, at = this.now().toISOString();
    if (!['succeeded', 'failed'].includes(status)) { if (['waiting', 'queued'].includes(status) && !relay) this.#wrote(place, at); return; }
    this.#put({ id: `turn:${id}`, kind: 'work', place, where: this.#where(place), title: plainLine(prompt, 120), relayed: Boolean(relay), ...(relay === 'assistant' ? { retried: true } : {}), startedAt: createdAt,
      last: { status, at: endedAt || at, text: ends(String(status === 'failed' ? error || text || '' : text || ''), ITEM_TEXT) }, status: 'open', at });
  }
  #origin(kind, record) {
    if (!record) return null;
    const key = `${kind}:${record.id}`; if (this.origins.has(key)) { const id = this.origins.get(key); return id ? this.db.get('roomMessages', id) : null; }
    const origin = originOf(this.db, record); this.origins.set(key, origin?.id || null);
    while (this.origins.size > 2000) this.origins.delete(this.origins.keys().next().value);
    return origin;
  }
  /** Instructions something still runs for (`true`), or is only queued for (since when). */
  #busyOrigins(projects) {
    const busy = new Map(), here = record => projects.has(record.projectId);
    for (const [kind, records] of [['runs', this.db.activeRuns()], ['tasks', this.db.chatTasks(['ready', 'in_progress', 'waiting_discussion'])], ['coordinationRequests', this.db.schedulableRequests()]])
      for (const record of records) if (here(record)) {
        const origin = this.#origin(kind, record); if (!origin) continue;
        const id = `work:${origin.id}`, waits = kind === 'tasks' && record.status === 'ready' || kind === 'coordinationRequests' && record.status === 'queued';
        busy.set(id, !waits || busy.get(id) === true ? true : Math.max(busy.get(id) || 0, Date.parse(record.createdAt) || 0));
      }
    return busy;
  }
  #settle() {
    const now = this.now().getTime(), open = [...this.#matters().values()].filter(m => m.status === 'open' && now - Date.parse(m.last.at) >= (m.place.sessionId ? 0 : SETTLE_MS));
    if (!open.length) return;
    const busy = this.#busyOrigins(new Set(open.map(m => m.place.projectId))), tell = this.tell();
    for (const m of open) {
      // Something queued behind a device that is away does not hold back for long what is there already.
      const waits = busy.get(m.id); if (waits === true || waits !== undefined && now - Math.max(waits, Date.parse(m.last.at)) < REPORT_WAIT_MS) continue;
      const failures = Object.values(m.failures || {}), last = failures.at(-1) || m.last, failed = last.status === 'failed', minutes = minutesBetween(m.startedAt, m.last.at);
      // A turn that carries on by itself when the quota is back is not over.
      if (failed && last.runId && this.db.list('scheduledJobs').some(job => job.autoContinue?.runId === last.runId && job.enabled !== false)) continue;
      const status = last.status === 'interrupted' ? 'stopped' : this.watched(m.place) ? 'seen' : failed ? tell.failures ? 'due' : 'skipped' : m.relayed || tell.minutes && minutes >= tell.minutes ? 'due' : 'held';
      // Every role that failed is named, and what ended last besides.
      const also = [...failures.slice(0, -1), m.last].filter(item => item.runId !== last.runId || !item.runId && item !== last);
      this.#put({ ...m, status, minutes, last, also, newest: m.last, at: this.now().toISOString() });
    }
  }

  // --- Questions -------------------------------------------------------------------------------------------------------
  #questions(state) {
    const cards = new Map(), now = this.now();
    for (const card of this.db.pendingApprovals()) {
      const run = this.db.get('runs', card.runId); if (!run?.projectId) continue;
      const project = this.db.get('projects', run.projectId); if (project?.systemConfig && !project.assistant) continue;
      // Nobody can answer while the device is away or the turn is being stopped.
      if (['reconciling', 'stopping'].includes(run.status)) { cards.set(`card:${card.id}`, null); continue; }
      cards.set(`card:${card.id}`, { place: { projectId: run.projectId, conversationId: conversationIdOf(run) }, role: run.roleSnapshot?.name || '',
        ...(card.kind === 'question' ? { questions: card.questions || [] } : { permission: plainLine(permissionText(card), 600) }), card: { kind: card.kind === 'question' ? 'run' : 'approval', id: card.id } });
    }
    for (const turn of this.sessionQuestions()) cards.set(`session:${turn.id}:${turn.question.id}`, { place: { nodeId: turn.nodeId, runtime: turn.runtime, sessionId: turn.sessionId }, role: '', questions: turn.question.questions, card: { kind: 'session', id: turn.id, nodeId: turn.nodeId, questionId: turn.question.id } });
    for (const [id, card] of cards) if (card && !this.#matters().has(id)) this.#put({ id, kind: 'question', ...card, where: this.#where(card.place), ask: askLine(card), status: 'new', at: now.toISOString() });
    const reading = new Set([...this.#matters().values()].filter(m => m.status === 'deciding').map(m => m.taskId));
    // Answered on the page, withdrawn by the CLI, or its turn ended.
    for (const m of this.#matters().values()) if (['new', 'waiting', 'deciding'].includes(m.status) && m.card && !cards.has(m.id)) this.#put({ ...m, status: 'answered', by: 'page', answer: this.#givenAnswer(m) });
    // A question the rules were to settle and did not goes to the user, whatever became of that turn.
    for (const m of this.#matters().values()) if (m.status === 'deciding' && (now.getTime() - Date.parse(m.decideAt) > DECIDE_MS || !['ready', 'in_progress'].includes(this.db.get('tasks', m.taskId)?.status))) this.#put({ ...m, status: 'new' });
    // A turn that never began to read them would only keep its place before the user's own messages.
    for (const taskId of reading) if (![...this.#matters().values()].some(m => m.status === 'deciding' && m.taskId === taskId)) this.#callOff(taskId);
    // What the assistant itself asks somebody who wrote in WeChat goes there, whatever the page shows and the settings leave out.
    const { answers } = this.tell(), direct = m => isOwn(m) && this.#toWechat(this.db.get('runs', this.db.get('approvals', m.card.id)?.runId));
    const fresh = [...this.#matters().values()].filter(m => m.status === 'new' && cards.get(m.id) !== null && (direct(m) || answers && !this.watched(m.place)));
    // Questions of the same moment go out as one message.
    if (!fresh.length || now.getTime() - Math.min(...fresh.map(m => Date.parse(m.at))) < MERGE_MS) return;
    const read = this.#decide(state, fresh), asking = fresh.filter(m => !read.has(m.id)); if (!asking.length) return;
    const id = `notice-${randomUUID()}`;
    const told = asking.map(m => this.#put({ ...m, status: 'waiting', number: m.decideAt ? m.number : this.#number(state), noticeId: id, toldAt: now.toISOString() }));
    // Its own question already stands in its conversation as a card.
    this.#say(state, id, told.map(questionText).join('\n\n'), 'answer', { internal: told.every(isOwn) });
  }
  /**
   * With rules of the user, the assistant reads a role's question first and answers it when a rule already says what to
   * choose; without them, without options to choose from, or while it cannot work at once, the question goes straight to the user. Returns what it reads.
   */
  #decide(state, fresh) {
    const items = String(this.rules() || '').trim() ? fresh.filter(m => !m.decideAt && m.questions && m.card && !isOwn(m) && m.questions.every(q => q.options?.length && !q.secret)) : [];
    if (!items.length || this.#busy() || !this.#able() || !this.#slot()) return new Set();
    const numbered = items.map(m => this.#put({ ...m, status: 'deciding', number: this.#number(state), decideAt: this.now().toISOString() }));
    const text = tr('assistantReports.decide', { items: numbered.map(m => tr('assistantReports.decideItem', { mark: mark(m.number), where: m.where, role: m.role ? ` ${m.role}` : '', text: choicesText(m) })).join('\n\n') });
    const message = this.rooms.postSystemTask(ASSISTANT_PROJECT_ID, { id: `decide-${randomUUID()}`, roleId: ASSISTANT_ROLE_ID, text, source: { kind: 'assistant_question', matters: numbered.map(m => m.id) } });
    for (const m of numbered) this.#put({ ...m, taskId: message.taskIds[0] });
    this.schedule(); return new Set(numbered.map(m => m.id));
  }
  #busy() { return this.db.activeRuns().some(r => r.projectId === ASSISTANT_PROJECT_ID) || this.db.chatTasks(['ready', 'in_progress']).some(t => t.projectId === ASSISTANT_PROJECT_ID); }
  /** Whether the assistant's device and CLI can work now. */
  #able() { const role = this.db.get('roles', ASSISTANT_ROLE_ID); return this.online(role.nodeId) && !cliUnavailable(this.db.get('workers', role.nodeId), role.runtime, role.model); }
  /** Whether its device has room for one more turn; the role that asks keeps its own place while it waits. */
  #slot() { const { nodeId } = this.db.get('roles', ASSISTANT_ROLE_ID), worker = this.db.get('workers', nodeId); return this.db.activeRuns(nodeId).length + reservedTerminalSlots(this.db, nodeId) + (worker?.organizerBusy || 0) < (worker?.capacity || 1); }
  #givenAnswer(m) {
    const given = m.card.kind === 'session' ? null : this.db.get('approvals', m.card.id)?.answers;
    return given ? Object.values(given).flat().join(', ').slice(0, 200) : '';
  }

  // --- Finished work ---------------------------------------------------------------------------------------------------
  #report(state) {
    const now = this.now(), all = [...this.#matters().values()], tell = this.tell();
    // A report the assistant never wrote (its turn was withdrawn or refused, could not start for long, or went on where nobody
    // can see it) is told in the fixed form.
    for (const taskId of new Set(all.filter(m => m.status === 'reporting').map(m => m.taskId || ''))) {
      const task = this.db.get('tasks', taskId), run = this.db.get('runs', task?.currentRunId || ''), since = at => now.getTime() - Date.parse(at);
      const late = task?.status === 'ready' && !run && since(task.createdAt) > REPORT_WAIT_MS, lost = run?.status === 'reconciling' && since(run.updatedAt || run.createdAt) > REPORT_WAIT_MS;
      if (['ready', 'in_progress'].includes(task?.status) && !late && !lost || run?.finishedAt && since(run.finishedAt) < SETTLE_MS) continue;
      this.#callOff(taskId);
      this.#plain(state, all.filter(m => m.status === 'reporting' && (m.taskId || '') === taskId));
    }
    const due = all.filter(m => m.status === 'due'), held = all.filter(m => m.status === 'held');
    let summary = false;
    // What ended a moment ago is about to be sorted and still belongs to this summary.
    const ending = all.some(m => m.status === 'open' && now.getTime() - Date.parse(m.last.at) < SETTLE_MS);
    if (!ending && state.summaryDay !== day(now) && tell.summary && local(now) >= tell.summary) { state.summaryDay = day(now); summary = true; }
    if (!due.length && !(summary && held.length)) return;
    const oldest = list => list.sort((a, b) => String(a.last.at).localeCompare(String(b.last.at)));
    const waited = due.length ? now.getTime() - Math.min(...due.map(m => Date.parse(m.at))) : MERGE_MS;
    if (waited < MERGE_MS) { if (summary) state.summaryDay = ''; return; }
    const items = oldest([...oldest(due), ...oldest(held)].slice(0, summary ? SUMMARY_ITEMS : REPORT_ITEMS));
    // An evening with more than one message holds goes on in the next one.
    if (summary && due.length + held.length > items.length) state.summaryDay = '';
    const busy = this.#busy();
    // The user's own question goes first; a device or CLI that cannot work now does not hold the news back.
    if (!this.#able() || busy && waited > REPORT_WAIT_MS) return this.#plain(state, items);
    if (busy) { if (summary) state.summaryDay = ''; return; }
    // The number an item was told by before stays aside: it is the one the user knows when this report ends up not sent.
    const numbered = items.map(m => this.#put({ ...m, number: this.#number(state), toldAs: m.toldAt ? m.number : null, status: 'reporting', telling: [m.last, ...m.also || []].map(item => item.runId) }));
    const each = Math.min(ITEM_TEXT, Math.floor(REPORT_TEXT / numbered.length));
    const text = tr('assistantReports.event', { items: numbered.map(m => tr('assistantReports.item', { mark: mark(m.number), where: m.where, asked: m.title, minutes: Math.max(1, m.minutes), outcome: tr(`assistantReports.${m.last.status === 'failed' ? 'failed' : m.last.status === 'decided' ? 'decided' : 'done'}`),
      id: m.last.messageId || m.place.sessionId || '-', text: this.#results(m).map((text, _, all) => ends(text, Math.floor(each / all.length))).join('\n\n') || '-' })).join('\n\n') })
      + (numbered.some(m => m.last.status === 'failed' && !m.retried) ? `\n\n${tr('assistantReports.retry')}` : '');
    const message = this.rooms.postSystemTask(ASSISTANT_PROJECT_ID, { id: `report-${randomUUID()}`, roleId: ASSISTANT_ROLE_ID, text, source: { kind: 'assistant_report', matters: numbered.map(m => m.id) } });
    for (const m of numbered) this.#put({ ...m, taskId: message.taskIds[0] });
    this.schedule();
  }
  /** What an item ended with: one text, or one for each role that has to be named. */
  #results(m) { const all = [m.last, ...m.also || []]; return all.map(({ text, messageId, role }) => `${all.length > 1 && role ? `${role}: ` : ''}${text ?? this.db.get('roomMessages', messageId)?.text ?? ''}`); }
  /** A turn of the assistant nobody needs any more, unless it has begun. */
  #callOff(taskId) {
    const task = this.db.get('tasks', taskId); if (task?.status !== 'ready' || task.currentRunId) return;
    const request = this.db.get('coordinationRequests', task.requestId || `task:${task.id}`);
    this.db.put('tasks', { ...task, status: 'cancelled', waitingReason: null });
    if (request && !request.currentRunId) this.db.put('coordinationRequests', { ...request, status: 'cancelled', updatedAt: this.now().toISOString() });
  }
  /** The fixed form, for when the assistant itself cannot write. */
  #plain(state, items) {
    const id = `notice-${randomUUID()}`, at = this.now().toISOString();
    // Each has its number before the first counts as told, so that none stands twice in one message.
    const numbered = items.map(m => m.number && m.status === 'reporting' ? m : this.#put({ ...m, number: this.#number(state), status: 'reporting' }));
    const told = numbered.map(({ toldAs, ...m }) => this.#put({ ...m, status: 'reported', taskId: null, noticeId: id, toldAt: at }));
    this.#say(state, id, told.map(m => tr(`assistantReports.${m.last.status === 'failed' ? 'plainFailed' : m.last.status === 'decided' ? 'plainDecided' : 'plainDone'}`, { mark: mark(m.number), where: m.where, minutes: Math.max(1, m.minutes), text: this.#results(m).map(text => plainLine(text, 160)).filter(Boolean).join(' / ') || m.title })).join('\n'), items.every(m => m.last.status === 'failed') ? 'failure' : 'reply');
  }
  /** The assistant's own reply: a report, or an answer to something said in WeChat, goes there too. */
  #ownReply(state, m) {
    if (m.sender !== 'agent' || m.id !== `result-${m.runId}`) return;
    const run = this.db.get('runs', m.runId), source = this.db.get('roomMessages', run?.sourceMessageId || '');
    if (source?.source?.kind === 'assistant_report') {
      const items = [...this.#matters().values()].filter(item => item.taskId === run.taskId), waiting = items.filter(item => item.status === 'reporting');
      if (run.status !== 'succeeded' || !String(run.result || '').trim()) return waiting.length ? this.#plain(state, waiting) : undefined;
      // Held not worth a message: the items end here all the same and nothing goes out. The number of this report never reached
      // the user, so an item keeps the one it was told by before, and one never told has none they could name.
      const silent = this.#unsaid(run);
      for (const { toldAs, ...item } of items) {
        const told = { ...item, taskId: null, ...(silent ? { number: toldAs ?? item.number } : { noticeId: m.id, toldAt: m.createdAt }) };
        if (item.status === 'reporting') { this.#put({ ...told, status: 'reported' }); continue; }
        // More of it ended meanwhile: its number holds from now on, and what is new comes with the next report.
        const failures = Object.fromEntries(Object.entries(item.failures || {}).filter(([, failure]) => !item.telling?.includes(failure.runId)));
        this.#put({ ...told, ...(['open', 'due', 'held'].includes(item.status) ? { status: 'open', last: item.status === 'open' ? item.last : item.newest || item.last, failures } : {}) });
      }
      // Told in the fixed form already when the turn took too long.
      if (items.length && !silent) state.outbox.push({ id: m.id, kind: 'reply' });
    } else if (this.#toWechat(run) && !this.#unsaid(run)) state.outbox.push({ id: m.id, kind: 'reply' });
  }
  /** The reply of a scheduled task or of a report that stays on the page: nothing was worth a message. What the user wrote into the turn gets its answer all the same. */
  #unsaid(run) {
    if (run?.status !== 'succeeded' || !nothingToTell(run.result)) return false;
    const ids = timedRuns(this.db, run) || (this.db.get('roomMessages', run.sourceMessageId || '')?.source?.kind === 'assistant_report' ? [run.id] : null);
    return Boolean(ids) && !joinedByUser(this.db, run.projectId, ids);
  }
  /** What the assistant said after an item was told. Files that arrived, a scheduled task that began and one that found nothing are none of it. */
  #saidSince(m) {
    return this.db.conversationMessages(ASSISTANT_PROJECT_ID, ASSISTANT_PROJECT_ID, { from: m.noticeId }).filter(item => item.id !== m.noticeId && item.visibility !== 'internal' && item.about !== FILE_NOTICE
      && !item.scheduledJobId && !(item.id === `result-${item.runId}` && this.#unsaid(this.db.get('runs', item.runId))));
  }
  /** wb call --wechat: words of the assistant for the user's phone, at once and from any turn; its conversation keeps them. */
  async tellUser(run, text) {
    const words = await pageScript(String(text || '').trim()); if (!words || words.length > 12000) throw new Error(tr('assistantReports.relayUsage'));
    if (!this.active()) throw new Error(tr(this.channel.view().off ? 'wechat.off' : 'assistantReports.unbound'));
    const id = relayId(this.db, [run.id, 'wechat', words]);
    if (!this.db.get('roomMessages', id)) { const state = this.#state(); this.#say(state, id, words, 'reply'); this.db.put(STATE, state); this.change(); }
    // One more pass when a send was already on its way as this one was added.
    await this.#send(); if (this.#state().outbox.some(item => item.id === id && !item.failed)) await this.#send();
    const stopped = this.#state().unsent?.includes(id); if (!stopped && !this.#waits(id)) return { sent: true };
    return { sent: false, note: tr(stopped || this.channel.view().off ? 'wechat.stopped' : 'assistantReports.notTaken') };
  }
  /** Asked in WeChat, or by a timer the user set in this conversation: not what was asked on the page. */
  #toWechat(run) {
    const pending = [run], seen = new Set();
    while (pending.length) {
      const item = pending.shift(); if (!item || seen.has(item.id)) continue; seen.add(item.id);
      if (item.sender === 'human') {
        // Continued by itself after its quota came back: it goes where the turn it continues would have gone.
        const before = item.scheduledJobId && continuedRun(this.db, item); if (before) { pending.push(this.db.get('runs', before)); continue; }
        return item.via === 'wechat' || Boolean(item.scheduledJobId);
      }
      if (item.source?.kind === 'assistant_report') return true;
      pending.push(this.db.get('roomMessages', item.sourceMessageId || ''), this.db.get('tasks', item.taskId || ''), this.db.get('coordinationRequests', item.requestId || ''), this.db.get('coordinationRequests', item.continuationOf || ''));
    }
    return false;
  }
  /** Whether the phone notifications leave an event to the assistant. */
  covers({ kind, projectId, run }) {
    if (projectId === ASSISTANT_PROJECT_ID && run && kind === 'reply' && this.#unsaid(run)) return true;
    if (!this.active() || this.broken) return false;
    const tell = this.tell();
    if (projectId === ASSISTANT_PROJECT_ID) return Boolean(run && this.#toWechat(run)) || kind === 'answer' && tell.answers;
    // What goes back to no instruction of the user (a timer, a guest) is in no list here.
    const origin = run && this.#origin('runs', run); if (kind !== 'answer' && run && !origin) return false;
    // With neither single messages nor a summary, a reply is told only where the user had it asked through the assistant.
    return kind === 'answer' ? tell.answers : kind === 'failure' ? tell.failures : Boolean(tell.minutes || tell.summary || origin?.relay);
  }

  // --- To WeChat -------------------------------------------------------------------------------------------------------
  #say(state, id, text, kind, { internal = false, about = null } = {}) {
    this.rooms.assistantNotice({ id, text, internal, about });
    state.outbox.push({ id, kind, ...(about === FILE_NOTICE ? { boundAt: this.channel.view().boundAt } : {}) });
  }
  /** Tells the user something outside a turn, in WeChat while it is bound. */
  say(text, about = null) { this.#saySoon(text, this.active(), about); }
  /** Says something outside a tick (an answer that did not work). */
  #saySoon(text, wechat, about = null) {
    const id = `notice-${randomUUID()}`, state = this.#state();
    if (wechat) this.#say(state, id, text, 'reply', { about }); else this.rooms.assistantNotice({ id, text, about });
    this.db.put(STATE, state); this.change(); void this.#send();
  }
  #send() { return this.sending ||= this.#drain().catch(error => this.#fault(error)).finally(() => { this.sending = this.going = null; }); }
  /** A message of the conversation as WeChat shows it, in the script the page shows. */
  #text(id) { return pageScript(wechatText(this.db.get('roomMessages', id)?.text || '')); }
  /** Whether it is still to be sent: WeChat switched off, even for a moment, clears what waited. */
  #waits(id) { return this.#state().outbox.some(item => item.id === id); }
  async #toPhone(entry, text = null) { this.notify({ kind: entry.kind, projectId: ASSISTANT_PROJECT_ID, conversationId: ASSISTANT_PROJECT_ID, role: '', text: text ?? await this.#text(entry.id) }); }
  async #drain() {
    for (let entry; (entry = this.#state().outbox.find(item => !item.failed));) {
      this.going = entry.id; const text = await this.#text(entry.id);
      if (entry.boundAt && entry.boundAt !== this.channel.view().boundAt) { this.#entry(entry.id, null); continue; }
      const result = !text ? { delivered: true } : this.#waits(entry.id) ? await this.channel.send(text, { ref: entry.id }) : { delivered: false };
      this.#entry(entry.id, result.delivered ? null : { ...entry, failed: true, at: this.now().toISOString() });
      if (!result.delivered) await this.#toPhone(entry, text);
    }
  }
  #entry(id, value) {
    const state = this.#state(), old = this.now().getTime() - RESEND_MS;
    state.outbox = state.outbox.flatMap(item => item.id === id ? value ? [value] : [] : [item]).filter(item => !item.failed || Date.parse(item.at) > old).slice(-30);
    if (!value && state.unsent) state.unsent = state.unsent.filter(item => item !== id);
    this.db.put(STATE, state);
  }
  /** WeChat takes messages again once the user wrote: what it refused before goes out as one, each question by itself so that a quote names it. */
  async #catchUp() {
    const binding = this.channel.view().boundAt;
    const missed = this.#state().outbox.filter(item => item.failed && (!item.boundAt || item.boundAt === binding));
    if (!missed.length) return;
    // A question answered meanwhile is not asked again; one the rules settled is news in its report.
    const asked = item => [...this.#matters().values()].filter(m => m.noticeId === item.id && m.kind === 'question' && m.by !== 'rules'), news = missed.filter(item => !asked(item).length);
    for (const item of missed) if (!news.includes(item) && !asked(item).some(m => m.status === 'waiting')) this.#entry(item.id, null);
    for (const group of [news, ...missed.filter(item => asked(item).some(m => m.status === 'waiting')).map(item => [item])]) {
      const texts = (await Promise.all(group.map(item => this.#text(item.id)))).filter(Boolean);
      if (this.channel.view().boundAt !== binding) return;
      if (!group.some(item => this.#waits(item.id))) continue;
      if (texts.length && !(await this.channel.send(texts.join('\n\n'), { ref: group.length === 1 ? group[0].id : null })).delivered) return;
      for (const item of group) this.#entry(item.id, null);
    }
  }

  // --- From the user ---------------------------------------------------------------------------------------------------
  /** One message of the bound WeChat user: an answer a rule can place, or a message to the assistant. */
  async receive(m) {
    const id = `wx-${createHash('sha256').update(m.id).digest('hex').slice(0, 40)}`;
    if (this.db.get('roomMessages', id) || this.#pictures()?.ids.includes(id)) return;
    // What had not reached the phone when this was written is not what it answers.
    const unseen = new Map(this.#state().outbox.map(item => [item.id, Boolean(item.failed)]));
    await this.sending; await this.#catchUp();
    const quoted = m.ref && this.db.get('roomMessages', m.ref) ? m.ref : await this.#quotedByText(m.quote?.text); let attachments = [], text = m.text;
    if (m.media?.length) { try { attachments = await this.saveMedia(m.media); } catch (error) { this.#saySoon(tr('wechat.mediaFailed', { reason: error.message }), true); if (!text) return; } }
    if (!text && !attachments.length) return this.#saySoon(tr('wechat.unsupported'), true);
    if (!text) return this.#keepPictures(id, attachments);
    const quote = !quoted && m.quote?.text || null;
    if (this.takeChoice({ id, text, replyToId: quoted, via: 'wechat', at: m.at, unseen, quote })) return this.#handPictures();
    const kept = this.#pictures();
    if (kept?.attachments.length + attachments.length > ATTACHMENT_COUNT) this.#handPictures();
    else if (kept) { attachments = [...kept.attachments, ...attachments]; this.db.remove(STATE, 'pictures'); }
    this.#hand({ id, text, quoted, quote, attachments });
  }
  /** WeChat sends a picture and the words about it as two messages: pictures wait a moment for them, also through a restart. */
  #pictures() { return this.db.get(STATE, 'pictures'); }
  #keepPictures(id, attachments) {
    for (const attachment of attachments) {
      if (this.#pictures()?.attachments.length >= ATTACHMENT_COUNT) this.#handPictures();
      const kept = this.#pictures();
      this.db.put(STATE, { id: 'pictures', ids: [...kept?.ids || [], id], attachments: [...kept?.attachments || [], attachment], at: this.now().toISOString() });
    }
  }
  #handPictures() {
    const kept = this.#pictures(); if (!kept) return;
    this.db.remove(STATE, 'pictures');
    this.#hand({ id: `wx-${createHash('sha256').update(kept.attachments.join(' ')).digest('hex').slice(0, 40)}`, text: '', attachments: kept.attachments });
  }
  /** A quote that names no message this side knows: found by its words among the last things said there. */
  async #quotedByText(quote) {
    const words = plainLine(quote || '', 300).replace(/\s*(\.{3}|\u2026)$/, ''); if (words.length < 2) return null;
    const recent = new Set([...this.#matters().values()].filter(m => m.noticeId).sort((a, b) => String(b.toldAt).localeCompare(String(a.toldAt))).slice(0, 40).map(m => m.noticeId));
    for (const id of recent) if (plainLine(await this.#text(id), 6000).includes(words)) return id;
    return null;
  }
  /** To the assistant; what no turn can take now (its CLI is signed out or out of quota) is answered with the reason. */
  #hand({ id, text, quoted = null, quote = null, attachments }) {
    // The assistant waits for an answer: what the user writes now is that answer, not a message behind the waiting turn.
    // Words about another item (its message quoted, or its number first) are not.
    const waiting = [...this.#matters().values()].filter(m => m.status === 'waiting'), number = Number(digits(text).match(/^\s*(\d{1,2})(?!\d)/)?.[1]);
    const own = attachments.length || !text || quote ? null : waiting.find(m => isOwn(m) && m.questions && !m.questions.some(q => q.secret));
    if (quote) text = `> ${plainLine(quote, 300)}\n\n${text}`;
    if (own && (!quoted || quoted === own.noticeId) && !waiting.some(m => m !== own && m.number === number)) {
      try { this.#give(own, Object.fromEntries(own.questions.map(q => [q.id, [text.slice(0, 4000)]]))); this.rooms.assistantHeard({ id, text, replyToId: quoted, via: 'wechat' }); return this.change(); }
      catch (error) { this.#fault(error); }
    }
    try { this.rooms.post(ASSISTANT_PROJECT_ID, { clientMessageId: id, text: text.slice(0, 12000), replyToId: quoted, attachmentIds: attachments, via: 'wechat' }); this.schedule(); this.change(); }
    catch (error) { this.rooms.assistantHeard({ id, text, replyToId: quoted, via: 'wechat' }); this.#saySoon(error.message, true); }
  }
  /**
   * Takes an answer given by letter, from WeChat or the page; null leaves the message to the assistant. `at` is when it was
   * written and `unseen` what had not arrived by then (true: the phone showed it instead); `quote` holds quoted words that name no message known here.
   */
  takeChoice({ id, text, replyToId = null, via = null, at = null, unseen = null, quote = null }) {
    const prior = this.db.get('roomMessages', id); if (prior) return !prior.fingerprint && prior.projectId === ASSISTANT_PROJECT_ID && prior.text === text ? prior : null;
    const choices = parseChoices(text); if (!choices) return null;
    const seen = (m, numbered = false) => !(unseen?.has(m.noticeId) && !(numbered && unseen.get(m.noticeId))) && !(at && Date.parse(at) < Date.parse(m.toldAt));
    const told = [...this.#matters().values()].filter(m => m.number && m.toldAt).sort((a, b) => String(b.toldAt).localeCompare(String(a.toldAt))), questions = told.filter(m => m.kind === 'question' && ['waiting', 'answered'].includes(m.status));
    const pairs = [], said = [];
    for (const { number, letters } of choices) {
      // A number given again means what was told last; letters for finished work are for the assistant to understand.
      let targets = number ? told.filter(m => m.number === number && seen(m, true)).slice(0, 1).filter(m => questions.includes(m)) : replyToId ? questions.filter(m => m.noticeId === replyToId) : [];
      if (!number && !replyToId) {
        // A bare letter answers the only open question, and only while that is the last thing the assistant said.
        if (quote) return null;
        targets = questions.filter(m => m.status === 'waiting');
        if (!targets.some(m => seen(m) && !this.#saidSince(m).some(item => !isOwn(m) || item.createdAt > m.toldAt))) return null;
      }
      const open = targets.filter(m => m.status === 'waiting');
      if (open.length > 1) { said.push(tr('assistantReports.which', { marks: open.map(m => `${mark(m.number)} ${m.where}`).join('\n'), example: `${open[0].number}${letters[0]}` })); continue; }
      if (!targets.length) return null;
      if (!open.length) { said.push(tr('assistantReports.answeredAlready', { mark: mark(targets[0].number), where: targets[0].where, answer: targets[0].answer || '-' })); continue; }
      pairs.push([open[0], letters]);
    }
    const message = this.rooms.assistantHeard({ id, text, replyToId, via });
    for (const [matter, letters] of pairs) { try { this.#answer(matter, letters); } catch (error) { said.push(`${mark(matter.number)} ${error.message}`); } }
    if (said.length) this.#saySoon(said.join('\n'), via === 'wechat');
    this.change(); return message;
  }
  #answer(m, letters) {
    const picked = [...letters], commandId = `assistant-${randomUUID()}`;
    if (m.permission !== undefined) {
      if (picked.length !== 1 || !'AB'.includes(picked[0])) throw new Error(tr('assistantReports.options', { letters: 'A, B' }));
      this.answers.approval(m.card.id, picked[0] === 'A' ? 'accept' : 'decline', commandId); this.#signed(m);
      return this.#put({ ...m, status: 'answered', by: 'user', answer: tr(picked[0] === 'A' ? 'assistantReports.allow' : 'assistantReports.refuse'), at: this.now().toISOString() });
    }
    const [first] = m.questions, given = {}, several = m.questions.length === 1 && first.multiSelect === true;
    if (m.questions.some(q => q.secret)) throw new Error(tr('assistantReports.secret'));
    if (!several && picked.length !== m.questions.length) throw new Error(tr('assistantReports.oneEach', { count: m.questions.length }));
    m.questions.forEach((q, index) => {
      const labels = (several ? [...new Set(picked)] : [picked[index]]).map(letter => (q.options || [])[LETTERS.indexOf(letter)]?.label);
      if (labels.some(label => !label)) throw new Error(tr('assistantReports.options', { letters: LETTERS.slice(0, (q.options || []).length).split('').join(', ') || '-' }));
      given[q.id] = labels;
    });
    return this.#give(m, given, commandId);
  }
  /** The chat shows that the answer came through the assistant, and whether it was its own by the user's rules. */
  #signed(m) { const card = this.db.get('approvals', m.card.id); if (card) this.db.put('approvals', { ...card, relay: m.status === 'deciding' ? 'assistant' : 'user' }); }
  #give(m, given, commandId = `assistant-${randomUUID()}`) {
    if (m.card.kind === 'session') this.answers.session(m.card.nodeId, m.card.id, { questionId: m.card.questionId, answers: given });
    else { this.answers.run(m.card.id, { answers: given, commandId }); this.#signed(m); }
    return this.#put({ ...m, status: 'answered', by: 'user', answer: Object.values(given).flat().join(', ').slice(0, 200), at: this.now().toISOString() });
  }
  /** Whether the user stands behind a turn: they wrote what started it, or had the assistant set the timer that did. */
  asked(run) {
    const source = this.db.get('roomMessages', run?.sourceMessageId || ''); if (source?.sender !== 'human') return false;
    // A turn continued by itself after its quota came back has the standing of the turn it continues.
    const before = source.scheduledJobId ? continuedRun(this.db, source) : null;
    return before ? this.asked(this.db.get('runs', before)) : true;
  }
  assertAsked(run) { if (!this.asked(run)) throw new Error(tr('assistantReports.notAsked')); }
  #told(number, fits) {
    const m = Number.isSafeInteger(number) ? [...this.#matters().values()].filter(x => x.number === number && fits(x)).sort((a, b) => String(b.toldAt || b.at).localeCompare(String(a.toldAt || a.at)))[0] : null;
    if (!m) throw new Error(tr('assistantReports.noItem', { number })); return m;
  }
  /**
   * wb call --item N: the user's words for one of the numbered items. A question takes them as its answer; anything else gets
   * them as a message where the item belongs. Never for a permission card. In a turn the user did not start, the assistant
   * may answer only the questions it was given to read, by the user's rules, and have a failed item tried again once.
   */
  async relay(run, { item, text, own = false, stop = false }) {
    const number = Number(String(item).replace(/^#/, '')), words = await pageScript(String(text || '').trim()), asked = this.asked(run);
    if (stop) { this.assertAsked(run); return this.stopItem(this.#told(number, m => m.toldAt)); }
    if (!words || words.length > 12000) throw new Error(tr('assistantReports.relayUsage'));
    // The same words for the same question once more in one turn: they are its answer already.
    const done = [...this.#matters().values()].find(m => m.number === number && m.given?.runId === run.id && m.given.words === words);
    if (done) return { sent: true, item: number, to: done.where, as: 'answer', answer: done.answer };
    const kind = this.db.get('roomMessages', run.sourceMessageId || '')?.source?.kind, m = this.#told(number, asked ? m => m.toldAt : m => ['deciding', 'reporting'].includes(m.status));
    const deciding = !asked && kind === 'assistant_question' && m.status === 'deciding' && m.taskId === run.taskId, retry = !asked && kind === 'assistant_report' && m.status === 'reporting' && m.taskId === run.taskId && m.last?.status === 'failed' && !m.retried;
    if (!asked && !deciding && !retry) throw new Error(tr('assistantReports.ownLimited'));
    if (m.card && ['waiting', 'deciding'].includes(m.status)) {
      if (m.permission !== undefined || m.questions.some(q => q.secret)) throw new Error(tr('assistantReports.byUserOnly', { number }));
      if (own && asked) throw new Error(tr('assistantReports.ownAnswer', { number }));
      const choices = parseChoices(words); let answered;
      if (choices?.length === 1 && !choices[0].number) answered = this.#answer(m, choices[0].letters);
      else if (m.questions.length === 1 && !deciding) answered = this.#give(m, { [m.questions[0].id]: [words] });
      else throw new Error(tr(deciding ? 'assistantReports.options' : 'assistantReports.oneEach', { count: m.questions.length, letters: 'A, B, …' }));
      answered = this.#put({ ...answered, given: { runId: run.id, words } });
      // What it decided by the rules is told with the next message, not as news of its own.
      if (deciding) this.#put({ ...answered, by: 'rules', status: 'held', title: m.ask, minutes: 0, last: { status: 'decided', at: answered.at, text: answered.answer } });
      this.change(); return { sent: true, item: number, to: m.where, as: 'answer', answer: answered.answer };
    }
    const relay = own || !asked ? 'assistant' : 'user', id = relayId(this.db, [run.id, m.id, relay, words]);
    if (m.place.sessionId) await this.sendToSession(m.place, { clientTurnId: id, text: relay === 'assistant' ? `${tr('assistantActions.ownPrefix')}\n${words}` : words, relay });
    else { this.rooms.post(m.place.projectId, { clientMessageId: id, conversationId: m.place.conversationId, text: words, replyToId: m.last?.messageId || null, relay }); this.schedule(); }
    if (retry) this.#put({ ...m, retried: true });
    this.change(); return { sent: true, item: number, to: m.where, as: 'message', id: m.place.sessionId ? undefined : id };
  }
}

/** Asked by the assistant itself, in its own conversation. */
const isOwn = m => m.place.projectId === ASSISTANT_PROJECT_ID;
/** What a CLI wants to do, for a permission card. */
function permissionText(card) {
  const item = card.params?.item || {}, command = item.command || card.params?.command;
  if (String(card.method || '').includes('fileChange')) return tr('push.approveFiles');
  return command ? tr('push.approveCommand', { command: Array.isArray(command) ? command.join(' ') : String(command) }) : tr('push.approveSomething');
}
const askLine = card => card.permission !== undefined ? card.permission
  : card.questions.map(q => `${plainLine(q.question || q.header, 300)}${(q.options || []).length ? ` (${q.options.slice(0, 8).map((o, i) => `${LETTERS[i]} ${plainLine(o.label, 80)}`).join('; ')})` : ''}`).join(' / ');
const optionLines = q => (q.options || []).slice(0, 8).map((o, i) => `${LETTERS[i]} ${plainLine(o.label, 120)}${o.description ? `\uff08${plainLine(o.description, 120)}\uff09` : ''}`);
/** The questions of a card with their options by letter, as the assistant reads them. */
const choicesText = m => m.questions.map((q, i) => [`${m.questions.length > 1 ? `${i + 1}) ` : ''}${plainLine(q.question || q.header, 600)}`, ...optionLines(q)].join('\n')).join('\n');
/** A question as it goes to the phone: the options by letter, one line each. */
function questionText(m) {
  const head = body => isOwn(m) ? `${mark(m.number)} ${body}` : tr('assistantReports.asks', { mark: mark(m.number), where: m.where, role: m.role ? ` ${m.role}` : '', text: body });
  if (m.permission !== undefined) return `${head(m.permission)}\nA ${tr('assistantReports.allow')}\nB ${tr('assistantReports.refuse')}`;
  if (!m.questions) return head(m.ask);
  if (m.questions.some(q => q.secret)) return `${head(plainLine(m.questions[0].question || m.questions[0].header, 600))}\n${tr('assistantReports.secret')}`;
  if (m.questions.length === 1) return [head(plainLine(m.questions[0].question || m.questions[0].header, 600)), ...optionLines(m.questions[0])].join('\n');
  return [head(tr('assistantReports.several', { count: m.questions.length, example: `${m.number}${'A'.repeat(m.questions.length)}` })), ...m.questions.flatMap((q, i) => [`${i + 1}) ${plainLine(q.question || q.header, 400)}`, ...optionLines(q)])].join('\n');
}
