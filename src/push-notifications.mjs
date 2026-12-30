import { createHash } from 'node:crypto';
import { tr } from './i18n.mjs';
import { conversationIdOf } from './group-conversations.mjs';

/**
 * Phone notifications through the person's own push server (ntfy on the remote-access relay, installed by
 * modules/remote-access/ops/install-push.sh). The install script prints one code with the server address, a topic, a
 * publish-only token for Home and a read-only token for phones; Home keeps it private (`pushNotifications` records, never in
 * the page state). Every few seconds Home reads what arrived since its cursor and sends at most one notification per event:
 * - answer: a role waits for the person (a question or permission card, or a reply that asks for confirmation);
 * - reply: a role's turn ended with a reply in a group chat (a stopped turn notifies nothing);
 * - failure: a role's turn failed, or a device dropped while roles were working on it.
 * A chat the person is looking at right now (a visible page reported it in the last 45 s) is skipped. Within a chat each kind
 * has its own sequence ID, so the phone shows the newest reply instead of a pile, and a later reply never hides a waiting
 * answer. Nothing is sent before a code is pasted, and pasting one starts from the current point: history is never sent.
 * Replies are limited to 20 a minute; answers and failures always go out.
 * While the assistant reports through WeChat, it covers these events (`covers`); what WeChat does not take comes back through `notify`.
 */
export const PUSH_EVENTS = Object.freeze(['answer', 'reply', 'failure']);
const PRESENCE_MS = 45000, PER_MINUTE = 20, RETRIES = [5000, 30000], TEXT_LIMIT = 180;
const CODE_PREFIX = 'wbpush:';
/** System projects are not the person's chats, except the assistant's: its replies and questions notify like any other. */
const hiddenProject = (db, id) => { const project = db.get('projects', id); return Boolean(project?.systemConfig && !project.assistant); };

/** Validates the install script's code: `wbpush:` + base64url JSON {url, topic, send, read}. */
export function parsePushCode(code) {
  const value = typeof code === 'string' ? code.trim() : '';
  if (!value.startsWith(CODE_PREFIX)) throw new Error(tr('push.invalidCode'));
  let data;
  try { data = JSON.parse(Buffer.from(value.slice(CODE_PREFIX.length), 'base64url').toString('utf8')); } catch { throw new Error(tr('push.invalidCode')); }
  const url = typeof data?.url === 'string' ? data.url.replace(/\/+$/, '') : '';
  let parsed = null; try { parsed = new URL(url); } catch {}
  const token = value => typeof value === 'string' && /^tk_[A-Za-z0-9]{29}$/.test(value);
  if (!parsed || parsed.protocol !== 'https:' || parsed.search || parsed.hash || parsed.username || !/^[A-Za-z0-9_-]{8,64}$/.test(data.topic || '') || !token(data.send) || !token(data.read))
    throw new Error(tr('push.invalidCode'));
  return { url, topic: data.topic, send: data.send, read: data.read };
}

/** A notification body: one line of plain text, code blocks and Markdown marks removed. */
export function plainLine(text, limit = TEXT_LIMIT) {
  const line = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)[#>*-]+\s/g, '$1').replace(/[*_~]{1,3}/g, '').replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

export class PushNotifications {
  /** `enabled` is the switch in Settings → Plugins; off, nothing is read or sent and the code is kept. */
  constructor({ db, enabled = () => true, sessionTitle = () => null, covers = () => false, fetch = globalThis.fetch, now = () => new Date(), schedule = (fn, ms) => setTimeout(fn, ms), log = console } = {}) {
    Object.assign(this, { db, enabled, sessionTitle, covers, fetch, now, schedule, log });
    this.presences = new Map(); this.sent = []; this.reported = false; this.switches = 0;
  }

  #config() { return this.db.get('pushNotifications', 'config'); }
  /** The code in use: none while the plugin is off. */
  #live() { const config = this.enabled() ? this.#config() : null; return config?.url ? config : null; }
  #state() { return this.db.get('pushNotifications', 'state') || { id: 'state', seq: 0, approvals: [] }; }

  /** What the settings page may see: never a token. */
  view() {
    const config = this.#config();
    return { configured: Boolean(this.enabled() && config?.url), url: config?.url || null, events: { ...Object.fromEntries(PUSH_EVENTS.map(kind => [kind, true])), ...(config?.events || {}) } };
  }

  /** Paste a code (or '' to stop sending) and/or switch events; applies at once. A new code starts from the current point. */
  configure({ code, events } = {}) {
    const old = this.#config();
    if (events !== undefined && (!events || typeof events !== 'object' || Array.isArray(events) || Object.entries(events).some(([kind, on]) => !PUSH_EVENTS.includes(kind) || typeof on !== 'boolean')))
      throw new Error(tr('push.invalidEvents'));
    const merged = { ...(old?.events || {}), ...(events || {}) };
    if (code !== undefined) {
      if (code === '' || code === null) { this.db.put('pushNotifications', { id: 'config', events: merged }); return this.view(); }
      const parsed = parsePushCode(code);
      this.db.transaction(() => {
        this.db.put('pushNotifications', { id: 'config', ...parsed, events: merged, configuredAt: this.now().toISOString() });
        this.#fromHere();
      });
      return this.view();
    }
    this.db.put('pushNotifications', { ...(old || { id: 'config' }), events: merged });
    return this.view();
  }

  /** Cards already waiting and messages already there count as seen: only what comes next is sent. */
  #fromHere() { this.db.put('pushNotifications', { id: 'state', seq: this.db.latestReceiptSeq(), approvals: this.db.pendingApprovals().map(item => item.id) }); }
  /** The plugin was switched on or off: what happened while it was off is not sent afterwards. */
  switched(on) { this.switches++; if (on) this.#fromHere(); }

  /** The address, topic and read-only token a phone app subscribes with. */
  subscription() {
    const config = this.#live();
    if (!config) throw new Error(tr('push.notConfigured'));
    return { url: config.url, topic: config.topic, token: config.read };
  }

  /** A page says which chat or CLI session it shows and whether it is visible; a hidden or closed page simply stops reporting. */
  presence(clientId, { projectId = null, conversationId = null, session = null, visible = false } = {}) {
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) throw new Error(tr('push.invalidPresence'));
    const at = this.now().getTime();
    for (const [id, item] of this.presences) if (at - item.at > PRESENCE_MS) this.presences.delete(id);
    const place = typeof projectId === 'string' && projectId ? { projectId, conversationId: typeof conversationId === 'string' && conversationId ? conversationId : projectId }
      : session && [session.nodeId, session.runtime, session.sessionId].every(value => typeof value === 'string' && value && value.length <= 200) ? { nodeId: session.nodeId, runtime: session.runtime, sessionId: session.sessionId } : null;
    if (!visible || !place) this.presences.delete(clientId);
    else if (this.presences.size < 200 || this.presences.has(clientId)) this.presences.set(clientId, { ...place, at });
    return { ok: true };
  }

  /** Whether a visible page shows this chat ({projectId, conversationId}) or session ({nodeId, runtime, sessionId}) right now. */
  watched(place) {
    const at = this.now().getTime(), keys = place.sessionId ? ['nodeId', 'runtime', 'sessionId'] : ['projectId', 'conversationId'];
    return [...this.presences.values()].some(item => at - item.at <= PRESENCE_MS && keys.every(key => item[key] === place[key]));
  }
  /** One notification from the assistant, under the same switches. */
  notify(item) {
    const config = this.#live();
    if (!config || config.events?.[item.kind] === false) return false;
    void this.#deliver(config, item); return true;
  }

  #chatName(projectId, conversationId) {
    const project = this.db.get('projects', projectId);
    const group = conversationId && conversationId !== projectId ? this.db.get('groupConversations', conversationId) : null;
    const title = conversationId === projectId ? project?.defaultChatTitle : group?.title;
    return [project?.name, title !== project?.name && title].filter(Boolean).join(' · ') || tr('push.appName');
  }

  /** Reads what arrived since the cursor and queues the notifications; returns how many were queued. */
  scan() {
    const config = this.#live();
    if (!config) return 0;
    const state = this.#state(), items = [];
    // Messages: Home's own arrival sequence, so nothing is skipped or repeated across restarts.
    const receipts = this.db.receiptsSince(state.seq, 200);
    for (const { seq, message } of receipts) {
      state.seq = seq;
      const item = this.#fromMessage(message);
      if (item) items.push(item);
    }
    // Cards: by id, not by the Worker's clock. An id is remembered while its card is pending; answered cards never return.
    const pending = this.db.pendingApprovals(), seen = new Set(state.approvals || []);
    let cardsChanged = pending.length !== seen.size || pending.some(card => !seen.has(card.id));
    for (const card of pending) {
      if (seen.has(card.id)) continue;
      const run = this.db.get('runs', card.runId);
      if (!run?.projectId || hiddenProject(this.db, run.projectId)) continue;
      items.push({ kind: 'answer', projectId: run.projectId, conversationId: conversationIdOf(run), role: run.roleSnapshot?.name || '', text: cardText(card), run });
    }
    state.approvals = pending.map(card => card.id);
    if (receipts.length || cardsChanged) this.db.put('pushNotifications', { ...state, id: 'state' });
    let queued = 0;
    for (const item of items) {
      if (config.events?.[item.kind] === false || this.watched(item) || !item.lost && this.covers(item)) continue;
      void this.#deliver(config, item); queued++;
    }
    return queued;
  }

  #fromMessage(message) {
    if (!message?.projectId || message.visibility === 'internal' || hiddenProject(this.db, message.projectId)) return null;
    const projectId = message.projectId, conversationId = conversationIdOf(message);
    if (message.sender === 'agent' && String(message.id).startsWith('result-')) {
      const runId = String(message.id).slice('result-'.length), run = this.db.get('runs', runId);
      // A turn someone stopped (the person, or a role correcting it) is not news.
      if (run?.status === 'interrupted') return null;
      const needsInput = message.kind === 'user_question' || this.db.get('runReports', runId)?.verdict === 'needs_input';
      const kind = needsInput ? 'answer' : run?.status === 'failed' ? 'failure' : 'reply';
      return { kind, projectId, conversationId, role: message.senderName || run?.roleSnapshot?.name || '', text: message.text, run };
    }
    if (message.sender === 'system' && message.kind === 'connection_lost') return { kind: 'failure', projectId, conversationId, role: '', text: message.text, lost: true };
    return null;
  }

  /**
   * What waits for the person, for the list behind the red dot. It starts at the first desktop visit; later visits catch up from
   * Home receipts, including while the app was closed. A question stays until it is answered, wherever it was asked: a card or a
   * question of the Sessions page as long as it is open, a reply that asks for confirmation until the person writes in that chat.
   * A failure is news: it leaves once its chat or session was opened.
   */
  desktopInbox() {
    const previous = this.db.get('pushNotifications', 'desktop');
    const state = previous || { id: 'desktop', seq: this.db.latestReceiptSeq(), items: [] };
    const receipts = this.db.receiptsSince(state.seq, 200);
    for (const { seq, message } of receipts) {
      state.seq = seq;
      if (message.sender === 'human' && !message.scheduledJobId && !message.guest)
        state.items = state.items.filter(entry => entry.kind !== 'answer' || entry.projectId !== message.projectId || entry.conversationId !== conversationIdOf(message));
      const item = this.#fromMessage(message);
      if (!item) continue;
      const run = message.id.startsWith('result-') ? this.db.get('runs', message.id.slice(7)) : null;
      const key = run?.taskId || message.id;
      if (item.kind === 'reply') {
        if (run?.taskId && run.status === 'succeeded') state.items = state.items.filter(entry => entry.key !== key);
        continue;
      }
      state.items = state.items.filter(entry => entry.key !== key);
      const seenThrough = state.readThrough?.[JSON.stringify([item.projectId, item.conversationId])] || 0;
      if (item.kind !== 'answer' && seq <= seenThrough) continue;
      state.items.push({ id: message.id, seq, key, kind: item.kind, text: plainLine(item.text), role: item.role,
        projectId: item.projectId, conversationId: item.conversationId, chat: this.#chatName(item.projectId, item.conversationId) });
    }
    if (!previous || receipts.length) this.db.put('pushNotifications', state);
    const cards = [];
    for (const card of this.db.pendingApprovals()) {
      const run = this.db.get('runs', card.runId);
      if (!run?.projectId || hiddenProject(this.db, run.projectId)) continue;
      // Nobody can answer while the device is away or the run is being stopped; the device's return brings the card back.
      if (run.status === 'reconciling' || run.status === 'stopping') continue;
      const conversationId = conversationIdOf(run);
      cards.push({ id: card.id, kind: 'approval', projectId: run.projectId, conversationId,
        chat: this.#chatName(run.projectId, conversationId), role: run.roleSnapshot?.name || '', text: plainLine(cardText(card)) });
    }
    return [...cards, ...this.#sessionQuestions(), ...state.items.slice().reverse()];
  }

  /** The page turns whose CLI asked something nobody answered yet, with the whole question. */
  sessionQuestions() { return this.#sessionQuestions().map(({ id }) => this.db.get('nativeTurns', id.slice(0, id.indexOf(':')))).filter(turn => turn?.question && !turn.question.answered); }
  /** Questions a CLI asked on the Sessions page and nobody answered yet, read from the turns that wait for them. */
  #sessionQuestions() {
    return this.db.db.prepare(`SELECT id, json_extract(data,'$.nodeId') AS nodeId, json_extract(data,'$.runtime') AS runtime, json_extract(data,'$.sessionId') AS sessionId,
        json_extract(data,'$.question.id') AS question, COALESCE(json_extract(data,'$.question.questions[0].question'), json_extract(data,'$.question.questions[0].header')) AS text
      FROM records INDEXED BY native_turn_live WHERE kind='nativeTurns' AND json_extract(data,'$.status')='waiting_user' AND json_extract(data,'$.status') IN ('starting','running','waiting_user','stopping')
        AND json_extract(data,'$.question.id') IS NOT NULL AND json_extract(data,'$.question.answered') IS NOT 1`).all()
      .map(({ id, question, text, ...session }) => ({ id: `${id}:${question}`, kind: 'approval', ...session, chat: this.#sessionName(session), role: '', text: plainLine(text) }));
  }

  #sessionName({ nodeId, runtime, sessionId }) { return this.sessionTitle(nodeId, runtime, sessionId) || tr('push.appName'); }

  /** A reply on the Sessions page ended, or the person sent something there: a failed one is listed, anything newer takes it off. */
  sessionTurn({ id, nodeId, runtime, sessionId, status, control, error }) {
    const state = this.db.get('pushNotifications', 'desktop');
    if (!state) return;
    const key = JSON.stringify([nodeId, runtime, sessionId]), items = state.items.filter(entry => entry.key !== key);
    if (status === 'failed' && !control) items.push({ id, key, kind: 'failure', nodeId, runtime, sessionId, chat: this.#sessionName({ nodeId, runtime, sessionId }), role: '', text: plainLine(error) });
    if (items.length !== state.items.length || status === 'failed') this.db.put('pushNotifications', { ...state, items });
  }

  /** A foreground owner view acknowledges only its confirmed chat snapshot. Reading takes failures off, never a question. */
  readDesktopChat({ projectId, conversationId, receiptCursor }) {
    if (typeof projectId !== 'string' || !projectId || typeof conversationId !== 'string' || !conversationId ||
        !Number.isSafeInteger(receiptCursor) || receiptCursor < 0 || receiptCursor > this.db.latestReceiptSeq()) {
      throw new Error('Invalid chat read receipt');
    }
    // An older Home also remembered opened cards (seenCards); they are listed again while they are open.
    const { seenCards, ...state } = this.db.get('pushNotifications', 'desktop') || {};
    if (!state.id) return false;
    const key = JSON.stringify([projectId, conversationId]);
    const previous = state.readThrough?.[key] || 0;
    const cursor = Math.max(previous, receiptCursor);
    let legacySeqs;
    const items = state.items.filter(item => {
      if (item.kind === 'answer' || item.projectId !== projectId || item.conversationId !== conversationId) return true;
      const seq = item.seq ?? (legacySeqs ??= this.db.receiptSeqs(projectId)).get(item.id);
      return seq === undefined || seq > cursor;
    });
    if (cursor === previous && items.length === state.items.length) return false;
    this.db.put('pushNotifications', { ...state, items, readThrough: { ...state.readThrough, [key]:cursor } });
    return items.length !== state.items.length;
  }

  /** Acknowledgement only removes the exact reminder seen by the user. Live approval cards follow their source status. */
  acknowledgeDesktop(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Invalid reminder IDs');
    const state = this.db.get('pushNotifications', 'desktop');
    if (state) this.db.put('pushNotifications', { ...state, items: state.items.filter(item => !ids.includes(item.id)) });
    return this.desktopInbox();
  }

  #payload(config, item) {
    const chat = item.projectId ? this.#chatName(item.projectId, item.conversationId) : tr('push.appName');
    const title = item.kind === 'answer' ? tr('push.titleAnswer', { chat }) : item.kind === 'failure' ? tr('push.titleFailure', { chat })
      : item.kind === 'reply' ? tr('push.titleReply', { chat, role: item.role || tr('push.someone') }) : tr('push.appName');
    const text = plainLine(item.text) || tr('push.openToSee');
    const origin = new URL(config.url).origin;
    // One sequence per chat and kind: the newest reply replaces the older reply, never a waiting answer or a failure.
    const key = `${item.projectId}:${item.conversationId}:${item.kind}`;
    return {
      topic: config.topic, title, message: item.kind === 'reply' || !item.role ? text : `${item.role}: ${text}`,
      priority: item.kind === 'reply' ? 3 : 4, tags: [item.kind],
      sequence_id: `wb${createHash('sha256').update(key).digest('hex').slice(0, 24)}`,
      ...(item.projectId ? { click: `${origin}/?open=chat&project=${encodeURIComponent(item.projectId)}&conversation=${encodeURIComponent(item.conversationId)}` } : {})
    };
  }

  /** Sends one notification; a failed send is retried twice (while the same code is set), then dropped. Never logs a token. */
  async #deliver(config, item, { retry = true, attempt = 0, switches = this.switches } = {}) {
    if (attempt === 0 && item.kind === 'reply') {
      const at = this.now().getTime();
      this.sent = this.sent.filter(time => at - time < 60000);
      if (this.sent.length >= PER_MINUTE) {
        if (!this.limited) { this.limited = true; this.log.error?.(tr('push.limitedLog', { count: PER_MINUTE })); }
        return false;
      }
      this.limited = false; this.sent.push(at);
    }
    if (attempt > 0) {
      const current = this.#live();
      if (!current || switches !== this.switches || current.configuredAt !== config.configuredAt) return false;
    }
    try {
      const response = await this.fetch(`${config.url}/`, { method: 'POST', headers: { authorization: `Bearer ${config.send}`, 'content-type': 'application/json' },
        body: JSON.stringify(this.#payload(config, item)), signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.reported = false;
      return true;
    } catch (error) {
      if (!this.reported) { this.reported = true; this.log.error?.(tr('push.sendFailedLog'), error instanceof Error ? error.message : String(error)); }
      if (retry && attempt < RETRIES.length) {
        const timer = this.schedule(() => { void this.#deliver(config, item, { retry, attempt: attempt + 1, switches }); }, RETRIES[attempt]);
        timer?.unref?.();
      }
      return false;
    }
  }
}

/** What a waiting card asks: the first question, or the command / file change a CLI wants to make. */
function cardText(card) {
  if (card.kind === 'question') return card.questions?.[0]?.question || card.questions?.[0]?.header || '';
  const item = card.params?.item || {}, command = item.command || card.params?.command;
  if (String(card.method || '').includes('fileChange')) return tr('push.approveFiles');
  return command ? tr('push.approveCommand', { command: Array.isArray(command) ? command.join(' ') : String(command) }) : tr('push.approveSomething');
}
