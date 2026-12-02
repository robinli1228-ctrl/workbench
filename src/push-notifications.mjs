import { createHash } from 'node:crypto';
import { tr } from './i18n.mjs';
import { conversationIdOf } from './group-conversations.mjs';

/**
 * Phone notifications through the person's own push server (ntfy on the remote-access relay, installed by
 * modules/remote-access/ops/install-push.sh). The install script prints one code with the server address, a topic, a
 * publish-only token for Home and a read-only token for phones; Home keeps it private (`pushNotifications` records, never in
 * the page state). Every few seconds Home reads what arrived since its cursor and sends at most one notification per event:
 * - answer: a role waits for the person (a question card, or a reply that asks for confirmation);
 * - reply: a role's turn ended with a reply in a group chat;
 * - failure: a role's turn failed, or a device dropped while roles were working on it.
 * A chat the person is looking at right now (a visible page reported it in the last 45 s) is skipped. Notifications of one chat
 * share a sequence ID, so a phone shows the newest one instead of a pile. Nothing is sent before a code is pasted, and pasting
 * one starts from the current point: history is never sent.
 */
export const PUSH_EVENTS = Object.freeze(['answer', 'reply', 'failure']);
const PRESENCE_MS = 45000, PER_MINUTE = 20, RETRIES = [5000, 30000], TEXT_LIMIT = 180;
const CODE_PREFIX = 'wbpush:';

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
  constructor({ db, fetch = globalThis.fetch, now = () => new Date(), schedule = (fn, ms) => setTimeout(fn, ms), log = console } = {}) {
    Object.assign(this, { db, fetch, now, schedule, log });
    this.presences = new Map(); this.sent = []; this.reported = false;
  }

  #config() { return this.db.get('pushNotifications', 'config'); }
  #state() { return this.db.get('pushNotifications', 'state') || { id: 'state', seq: 0, questionAt: '' }; }

  /** What the settings page may see: never a token. */
  view() {
    const config = this.#config();
    return { configured: Boolean(config?.url), url: config?.url || null, events: { ...Object.fromEntries(PUSH_EVENTS.map(kind => [kind, true])), ...(config?.events || {}) } };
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
        this.db.put('pushNotifications', { id: 'state', seq: this.db.latestReceiptSeq(), questionAt: this.now().toISOString() });
      });
      return this.view();
    }
    this.db.put('pushNotifications', { ...(old || { id: 'config' }), events: merged });
    return this.view();
  }

  /** The address, topic and read-only token a phone app subscribes with. */
  subscription() {
    const config = this.#config();
    if (!config?.url) throw new Error(tr('push.notConfigured'));
    return { url: config.url, topic: config.topic, token: config.read };
  }

  /** A page says which chat it shows and whether it is visible; a hidden or closed page simply stops reporting. */
  presence(clientId, { projectId = null, conversationId = null, visible = false } = {}) {
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) throw new Error(tr('push.invalidPresence'));
    const at = this.now().getTime();
    for (const [id, item] of this.presences) if (at - item.at > PRESENCE_MS) this.presences.delete(id);
    if (!visible || typeof projectId !== 'string' || !projectId) this.presences.delete(clientId);
    else if (this.presences.size < 200 || this.presences.has(clientId)) this.presences.set(clientId, { projectId, conversationId: typeof conversationId === 'string' && conversationId ? conversationId : projectId, at });
    return { ok: true };
  }

  #watched(projectId, conversationId) {
    const at = this.now().getTime();
    return [...this.presences.values()].some(item => at - item.at <= PRESENCE_MS && item.projectId === projectId && item.conversationId === conversationId);
  }

  #chatName(projectId, conversationId) {
    const project = this.db.get('projects', projectId);
    const group = conversationId && conversationId !== projectId ? this.db.get('groupConversations', conversationId) : null;
    return [project?.name, group?.title].filter(Boolean).join(' · ') || tr('push.appName');
  }

  /** Reads what arrived since the cursor and queues the notifications; returns how many were queued. */
  scan() {
    const config = this.#config();
    if (!config?.url) return 0;
    const state = this.#state(), items = [];
    const receipts = this.db.receiptsSince(state.seq, 200);
    for (const { seq, message } of receipts) {
      state.seq = seq;
      const item = this.#fromMessage(message);
      if (item) items.push(item);
    }
    let questionAt = state.questionAt || '';
    for (const approval of this.db.pendingQuestionsSince(questionAt)) {
      questionAt = String(approval.createdAt || questionAt) > questionAt ? String(approval.createdAt) : questionAt;
      const run = this.db.get('runs', approval.runId);
      if (!run?.projectId) continue;
      const question = approval.questions?.[0]?.question || approval.questions?.[0]?.header || '';
      items.push({ kind: 'answer', projectId: run.projectId, conversationId: conversationIdOf(run), role: run.roleSnapshot?.name || '', text: question });
    }
    state.questionAt = questionAt;
    if (receipts.length || questionAt !== this.#state().questionAt) this.db.put('pushNotifications', { ...state, id: 'state' });
    let queued = 0;
    for (const item of items) {
      if (config.events?.[item.kind] === false || this.#watched(item.projectId, item.conversationId)) continue;
      void this.#deliver(config, item); queued++;
    }
    return queued;
  }

  #fromMessage(message) {
    if (!message?.projectId || message.visibility === 'internal') return null;
    const projectId = message.projectId, conversationId = conversationIdOf(message);
    if (message.sender === 'agent' && String(message.id).startsWith('result-')) {
      const run = this.db.get('runs', String(message.id).slice('result-'.length));
      const kind = message.kind === 'user_question' ? 'answer' : run?.status === 'failed' ? 'failure' : 'reply';
      return { kind, projectId, conversationId, role: message.senderName || run?.roleSnapshot?.name || '', text: message.text };
    }
    if (message.sender === 'system' && message.kind === 'connection_lost') return { kind: 'failure', projectId, conversationId, role: '', text: message.text };
    return null;
  }

  /** A test notification, sent at once whatever the events and presence. */
  async test() {
    const config = this.#config();
    if (!config?.url) throw new Error(tr('push.notConfigured'));
    const ok = await this.#deliver(config, { kind: 'test', projectId: null, conversationId: null, role: '', text: tr('push.testText') }, { retry: false });
    if (!ok) throw new Error(tr('push.sendFailed'));
    return { ok: true };
  }

  #payload(config, item) {
    const chat = item.projectId ? this.#chatName(item.projectId, item.conversationId) : tr('push.appName');
    const title = item.kind === 'answer' ? tr('push.titleAnswer', { chat }) : item.kind === 'failure' ? tr('push.titleFailure', { chat })
      : item.kind === 'reply' ? tr('push.titleReply', { chat, role: item.role || tr('push.someone') }) : tr('push.appName');
    const text = plainLine(item.text) || tr('push.openToSee');
    const origin = new URL(config.url).origin;
    const key = item.projectId ? `${item.projectId}:${item.conversationId}` : 'test';
    return {
      topic: config.topic, title, message: item.kind === 'reply' || !item.role ? text : `${item.role}: ${text}`,
      priority: item.kind === 'reply' || item.kind === 'test' ? 3 : 4, tags: [item.kind],
      sequence_id: `wb${createHash('sha256').update(key).digest('hex').slice(0, 24)}`,
      ...(item.projectId ? { click: `${origin}/?open=chat&project=${encodeURIComponent(item.projectId)}&conversation=${encodeURIComponent(item.conversationId)}` } : {})
    };
  }

  /** Sends one notification; a failed send is retried twice, then dropped. Never logs a token. */
  async #deliver(config, item, { retry = true, attempt = 0 } = {}) {
    const at = this.now().getTime();
    this.sent = this.sent.filter(time => at - time < 60000);
    if (attempt === 0 && this.sent.length >= PER_MINUTE) return false;
    if (attempt === 0) this.sent.push(at);
    try {
      const response = await this.fetch(`${config.url}/`, { method: 'POST', headers: { authorization: `Bearer ${config.send}`, 'content-type': 'application/json' },
        body: JSON.stringify(this.#payload(config, item)), signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.reported = false;
      return true;
    } catch (error) {
      if (!this.reported) { this.reported = true; this.log.error?.(tr('push.sendFailedLog'), error instanceof Error ? error.message : String(error)); }
      if (retry && attempt < RETRIES.length) {
        const timer = this.schedule(() => { void this.#deliver(config, item, { retry, attempt: attempt + 1 }); }, RETRIES[attempt]);
        timer?.unref?.();
      }
      return false;
    }
  }
}
