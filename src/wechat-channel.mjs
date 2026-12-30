import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { qrSvg } from './qr-code.mjs';
import { WECHAT_CDN, cipherSize, wechatHost } from './wechat-media.mjs';
import { tr } from './i18n.mjs';

/**
 * The user's WeChat conversation with the assistant, over Tencent's ClawBot interface (iLink; its protocol is published in
 * the openclaw-weixin repository). Home only asks out over HTTPS: a long poll brings what the user writes, a plain request
 * sends. One WeChat account is bound by scanning a code in Settings; nobody else's messages are taken.
 * The bot's token, the user's ID, the poll cursor and the reply token stay in a private file of Home, never in the page
 * state, a log or an error. WeChat answers some sends with success although nothing arrives; only an answer with a message
 * ID counts as delivered.
 */
const LOGIN = 'https://ilinkai.weixin.qq.com', FILE = 'wechat', MEDIA_LIMIT = 20 * 1024 * 1024;
// The interface reads the first three numbers as the version of its own plugin; another host adds itself after them.
const PLUGIN = [2, 4, 10];
const POLL_MS = 35000, SEND_MS = 15000, STATUS_MS = 1000, RETRY_MS = 2000, REST_MS = 30000, STALE_MS = 3600000, TEXT_LIMIT = 3500, KEEP = 200;
const STALE = -14;

/** Message IDs are 64-bit numbers, more than JSON.parse keeps: they become strings first (property values only, never text). */
export function parseReply(text) {
  if (!text.trim()) return {};
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"(\s*:\s*-?\d+(?=\s*[,}\]]))?/g, (whole, number) => {
    if (!number || !/^"(?:message_id|msg_id|svr_id)"/.test(whole)) return whole;
    return whole.replace(/:\s*(-?\d+)$/, ':"$1"');
  }));
}
export { wechatHost };
/** Long texts go out in several messages, cut at a line end when there is one in the last third. */
export function chunks(text, limit = TEXT_LIMIT) {
  const parts = []; let rest = String(text || '').trim();
  while (rest.length > limit) {
    let at = Math.max(rest.lastIndexOf('\n', limit), 0); if (at < limit * 2 / 3) at = limit;
    if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at--;
    parts.push(rest.slice(0, at).trimEnd()); rest = rest.slice(at).trimStart();
  }
  return rest ? [...parts, rest] : parts;
}
/** Why the interface refused, in its own words when it gives any. */
const refusal = reply => reply.ret ? `ret=${reply.ret}${reply.errmsg ? ` ${String(reply.errmsg).slice(0, 200)}` : ''}` : null;
const messageId = message => String(message?.message_id || message?.client_id || message?.seq || '');
/** What the user sent, in the words of the chat: text and the transcript of a voice message; media by its kind. */
export function readMessage(message) {
  const items = Array.isArray(message.item_list) ? message.item_list : [], ref = items.map(item => item?.ref_msg).find(Boolean) || null, quoted = ref?.message_item || null;
  const text = items.map(item => item?.type === 1 ? item.text_item?.text : item?.type === 3 ? item.voice_item?.text : '').filter(part => typeof part === 'string' && part.trim()).join('\n').trim();
  const sent = new Date(Number(message.create_time_ms) || Date.now()), at = Number.isNaN(sent.getTime()) ? new Date() : sent;
  return { id: messageId(message), at: at.toISOString(), text,
    voice: items.some(item => item?.type === 3), media: items.filter(item => [2, 4, 5].includes(item?.type)),
    quote: ref ? { id: String(ref.svr_id || quoted?.msg_id || '') || null, text: String(quoted?.text_item?.text || ref.title || '').trim() || null } : null };
}

/** An AES key as the interface writes it: 32 hex digits, or Base64 of the 16 bytes or of those digits. */
function mediaKey(hex, encoded) {
  if (/^[0-9a-f]{32}$/i.test(hex || '')) return Buffer.from(hex, 'hex');
  const bytes = Buffer.from(String(encoded || ''), 'base64');
  return bytes.length === 16 ? bytes : /^[0-9a-f]{32}$/i.test(bytes.toString('latin1')) ? Buffer.from(bytes.toString('latin1'), 'hex') : null;
}

export class WechatChannel {
  /**
   * `store` keeps the private file (CredentialStore); `onMessage` gets each new message of the bound user, once. `enabled`
   * is the switch in Settings → Plugins: off, the channel is as good as unbound, and the account waits for the switch.
   */
  constructor({ store, version = '0', fetch = globalThis.fetch, now = () => Date.now(), enabled = () => true, onMessage = async () => {}, onChange = () => {}, log = console, wait } = {}) {
    Object.assign(this, { store, fetch, now, enabled, onMessage, onChange, log });
    this.wait = wait || ((ms, signal) => new Promise(resolve => { const timer = setTimeout(done, ms); timer.unref?.(); function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); } signal?.addEventListener('abort', done, { once: true }); }));
    this.agent = `AgentWorkbench/${String(version).replace(/[^0-9A-Za-z.-]/g, '') || '0'}`;
    this.saved = null; this.ready = false; this.state = 'off'; this.login = null; this.poll = null; this.writing = Promise.resolve(); this.switches = 0;
  }

  async start() { this.saved = await this.store.get(FILE); this.ready = true; if (this.saved?.token) this.#listen(); return this.view(); }
  stop() { this.login?.stop.abort(); this.poll?.abort(); this.poll = null; }
  /** The account in use; none while the plugin is off. */
  get #account() { return this.enabled() ? this.saved : null; }
  /** The plugin was switched on or off: what was being sent goes no further, and what the user wrote while it was off is not acted on later. */
  switched(on) {
    const account = this.saved; this.switches++;
    if (!on) { this.stop(); this.login = null; this.#set('off'); if (account?.token) this.#silence(account); }
    else if (account?.token) { void this.#save(account, { since: new Date(this.now()).toISOString() }); this.#listen(); }
    this.onChange();
  }
  /** WeChat hears that nobody listens for this account any more. */
  #silence(account) { void this.#post(account.baseUrl, 'msg/notifystop', {}, { token: account.token }).catch(() => {}); }

  /** What the settings page may see. */
  view() {
    const { login } = this, saved = this.#account;
    return { ready: this.ready, off: !this.enabled(), bound: Boolean(saved?.token), state: saved?.token ? this.state : 'off', boundAt: saved?.boundAt || null, lastInboundAt: saved?.lastInboundAt || null, lastSend: saved?.lastSend || null,
      login: login ? { state: login.state, qr: login.qr || null, needsCode: login.state === 'code' } : null };
  }

  #headers(token) {
    const [major, minor, patch] = PLUGIN;
    return { 'content-type': 'application/json', AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
      'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(major << 16 | minor << 8 | patch), ...(token ? { authorization: `Bearer ${token}` } : {}) };
  }
  async #post(base, path, body, { token, timeout = SEND_MS, signal } = {}) {
    const payload = token ? { ...body, base_info: { channel_version: `${PLUGIN.join('.')}/${this.agent}`, bot_agent: this.agent } } : body;
    const response = await this.fetch(`${base}/ilink/bot/${path}`, { method: 'POST', redirect: 'error', headers: this.#headers(token), body: JSON.stringify(payload), signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]) });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseReply(text);
  }
  /** One write at a time, so a reply token saved by the poll is not lost to a send that finishes at the same moment. */
  #write(work) { return this.writing = this.writing.catch(() => {}).then(work); }
  /** Only for the account still bound. A write that fails is logged: what was sent or received stays sent or received. */
  #save(account, change) {
    return this.#write(async () => {
      if (this.saved !== account) return;
      Object.assign(account, change); await this.store.set(FILE, account);
    }).catch(error => this.#fault(error));
  }
  #fault(error) { this.log.error?.(tr('wechat.log', { reason: error.message })); }
  #set(state) { if (this.state !== state) { this.state = state; this.onChange(); } }

  // --- Binding ---------------------------------------------------------------------------------------------------------
  /** A new code to scan. It follows the phone in the background; the page reads view() until the state is `bound`. */
  async beginLogin() {
    if (!this.enabled()) throw new Error(tr('wechat.off'));
    this.login?.stop.abort();
    const login = this.login = { state: 'loading', qr: null, code: null, base: LOGIN, stop: new AbortController(), refreshed: 0 };
    try { await this.#newCode(login); } catch (error) { if (this.login === login) this.login = null; throw new Error(tr('wechat.unreachable', { reason: error.message })); }
    void this.#follow(login).catch(error => { if (this.login === login) { login.state = 'failed'; this.#fault(error); this.onChange(); } });
    return this.view();
  }
  cancelLogin() { this.login?.stop.abort(); this.login = null; this.onChange(); return this.view(); }
  /** The digits WeChat shows on the phone when it asks for them. */
  enterCode(code) {
    if (this.login?.state !== 'code' || !/^\d{1,12}$/.test(String(code || '').trim())) throw new Error(tr('wechat.codeInvalid'));
    this.login.code = String(code).trim(); this.login.entered?.(); return this.view();
  }
  async #newCode(login) {
    const reply = await this.#post(LOGIN, 'get_bot_qrcode?bot_type=3', { local_token_list: this.saved?.token ? [this.saved.token] : [] }, { signal: login.stop.signal });
    if (typeof reply.qrcode !== 'string' || !reply.qrcode || typeof reply.qrcode_img_content !== 'string') throw new Error(reply.errmsg || 'no code');
    Object.assign(login, { key: reply.qrcode, qr: qrSvg(reply.qrcode_img_content), state: 'wait', code: null, base: LOGIN }); this.onChange();
  }
  async #follow(login) {
    const { signal } = login.stop, set = state => { if (login.state !== state) { login.state = state; this.onChange(); } };
    while (!signal.aborted) {
      const query = new URLSearchParams({ qrcode: login.key, ...(login.code ? { verify_code: login.code } : {}) }); let reply;
      const [major, minor, patch] = PLUGIN;
      try {
        const response = await this.fetch(`${login.base}/ilink/bot/get_qrcode_status?${query}`, { redirect: 'error', headers: { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(major << 16 | minor << 8 | patch) }, signal: AbortSignal.any([AbortSignal.timeout(POLL_MS), signal]) });
        reply = response.ok ? parseReply(await response.text()) : null;
      } catch { reply = null; }
      if (signal.aborted) return;
      const status = String(reply?.status || 'wait');
      if (status.includes('need_verifycode')) {
        login.code = null; set('code');
        await new Promise(resolve => { login.entered = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        continue;
      }
      if (status === 'scaned') { login.code = null; set('scanned'); }
      else if (status === 'scaned_but_redirect' && reply.redirect_host) { const host = wechatHost(reply.redirect_host); if (!host) throw new Error('redirect'); login.base = host; }
      else if (status === 'confirmed') return this.#bind(login, reply);
      // This account is bound here already: the login ends, and a connection that rested is tried again.
      else if (status === 'binded_redirect') { this.login = null; if (this.saved?.token) this.#listen(); this.onChange(); return; }
      else if (status === 'expired' || status === 'verify_code_blocked') {
        if (++login.refreshed > 3) { set('expired'); return; }
        await this.#newCode(login);
      }
      await this.wait(reply ? STATUS_MS : RETRY_MS, signal);
    }
  }
  async #bind(login, reply) {
    const baseUrl = wechatHost(reply.baseurl || LOGIN);
    if (!baseUrl || typeof reply.bot_token !== 'string' || !reply.bot_token || typeof reply.ilink_user_id !== 'string' || !reply.ilink_user_id) throw new Error('incomplete binding');
    const old = this.saved; this.poll?.abort();
    const account = { token: reply.bot_token, botId: reply.ilink_bot_id || null, userId: reply.ilink_user_id, baseUrl, cursor: '', contextToken: null, boundAt: new Date(this.now()).toISOString(), lastInboundAt: null, lastSend: null, received: [], sent: [] };
    const bound = await this.#write(async () => {
      if (login.stop.signal.aborted) return false;
      await this.store.set(FILE, account);
      // Called off while it was being written: the file holds again what counts.
      if (login.stop.signal.aborted) { await (this.saved ? this.store.set(FILE, this.saved) : this.store.remove(FILE)); return false; }
      this.saved = account; return true;
    }).catch(error => { if (old && this.saved === old) this.#listen(); throw error; });
    if (!bound || this.saved !== account) { if (old && this.saved === old && !this.login) this.#listen(); return; }
    this.login = null; this.state = 'off'; this.#listen(); this.onChange();
  }
  /** Forgets the account here; in WeChat the conversation stays until the user removes it. */
  async unbind() {
    const old = this.saved; this.login?.stop.abort(); this.login = null; this.poll?.abort(); this.poll = null;
    this.saved = null; this.#set('off'); await this.#write(() => this.store.remove(FILE));
    if (old?.token) this.#silence(old);
    this.onChange(); return this.view();
  }

  // --- Receiving -------------------------------------------------------------------------------------------------------
  #listen() { this.poll?.abort(); if (!this.enabled()) return; const stop = this.poll = new AbortController(); this.#set('connecting'); this.#receive(stop.signal, this.saved).catch(async error => { this.#fault(error); await this.wait(REST_MS, stop.signal); if (!stop.signal.aborted) this.#listen(); }); }
  async #receive(signal, account) {
    let failures = 0, timeout = POLL_MS, refused = 0;
    await this.#post(account.baseUrl, 'msg/notifystart', {}, { token: account.token, signal }).catch(() => {});
    const failed = () => { failures++; if (failures >= 3) this.#set('offline'); return this.wait(failures >= 3 ? REST_MS : RETRY_MS, signal); };
    while (!signal.aborted) {
      let reply; const asked = this.now();
      try { reply = await this.#post(account.baseUrl, 'getupdates', { get_updates_buf: account.cursor || '' }, { token: account.token, timeout: timeout + 5000, signal }); }
      catch (error) {
        if (signal.aborted) return;
        // A long poll that nobody answered in time is an empty one.
        if (error.name === 'TimeoutError') { failures = 0; continue; }
        await failed(); continue;
      }
      if (signal.aborted) return;
      if (reply?.ret === STALE || reply?.errcode === STALE) { this.#set('expired'); await this.wait(STALE_MS, signal); continue; }
      if (!reply || reply.ret || reply.errcode) { await failed(); continue; }
      failures = 0; this.#set('online');
      if (reply.longpolling_timeout_ms > 0) timeout = Math.min(60000, Math.max(5000, reply.longpolling_timeout_ms));
      let handled = true;
      for (const message of Array.isArray(reply.msgs) ? reply.msgs : []) {
        try { if (await this.#incoming(account, message)) refused = 0; }
        catch (error) {
          this.#fault(error);
          // Tried again a few times; then it is left behind, or it would hold every later message.
          if (++refused < 5) { handled = false; break; }
          refused = 0; this.#known(account, messageId(message));
        }
        // Unbound, or bound to another account, while that message was taken.
        if (signal.aborted) break;
      }
      // The cursor moves on only past messages the platform has taken; those before a failure are known by their ID.
      const all = handled && !signal.aborted;
      await this.#save(account, { ...(all && reply.get_updates_buf ? { cursor: reply.get_updates_buf } : {}), contextToken: account.contextToken, lastInboundAt: account.lastInboundAt, received: account.received });
      if (!handled) await this.wait(RETRY_MS, signal);
      // An empty answer that did not take the long poll's time is not asked for again at once.
      else if (!reply.msgs?.length && this.now() - asked < STATUS_MS) await this.wait(STATUS_MS, signal);
    }
  }
  async #incoming(account, message) {
    // Only the person who scanned the code is the user; the bot's own messages and any group are not.
    if (message?.message_type !== 1 || message.group_id || message.from_user_id !== account.userId) return false;
    const seen = readMessage(message);
    if (!seen.id || account.received.includes(seen.id) || account.since && seen.at < account.since) return false;
    if (message.context_token) account.contextToken = message.context_token;
    account.lastInboundAt = seen.at;
    const sent = seen.quote?.id ? account.sent.find(item => item.id === seen.quote.id) : null;
    await this.onMessage({ ...seen, ref: sent?.ref || null });
    this.#known(account, seen.id); return true;
  }
  #known(account, id) { account.received = [...account.received, id].slice(-KEEP); }

  /** An image, file or video the user sent, fetched from WeChat's own store and decrypted: {name, bytes}. */
  async media(item) {
    const body = item.image_item || item.file_item || item.video_item || {}, media = body.media || {};
    const address = media.full_url || (media.encrypt_query_param ? `${WECHAT_CDN}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}` : '');
    if (!address || !wechatHost(address)) throw new Error('no media address');
    const response = await this.fetch(address, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parts = []; let size = 0;
    for await (const part of response.body) { size += part.length; if (size > MEDIA_LIMIT) throw new Error('too large'); parts.push(part); }
    let bytes = Buffer.concat(parts); const key = mediaKey(item.image_item?.aeskey, media.aes_key);
    if (key) { const decipher = createDecipheriv('aes-128-ecb', key, null); bytes = Buffer.concat([decipher.update(bytes), decipher.final()]); }
    else if (!item.image_item) throw new Error('no media key');
    const png = bytes.subarray(1, 4).toString('latin1') === 'PNG';
    return { bytes, name: item.image_item ? `image.${png ? 'png' : 'jpg'}` : item.video_item ? 'video.mp4' : String(body.file_name || 'file') };
  }

  // --- Sending ---------------------------------------------------------------------------------------------------------
  /**
   * Sends one text; `ref` comes back with a message that quotes it. Returns whether all of it was delivered.
   * Nothing is sent twice: a request that failed on the way may have arrived, so it is reported and left to the caller.
   */
  async send(text, { ref = null } = {}) {
    const account = this.#account, { switches } = this; if (!account?.token) return { delivered: false, reason: 'unbound' };
    let reason = null;
    for (const part of chunks(text)) {
      // Parts already handed over stay sent; the text as a whole did not arrive.
      if (this.switches !== switches) return { delivered: false, reason: tr('wechat.stopped') };
      ({ reason } = await this.#deliver(account, { type: 1, text_item: { text: part } }, ref)); if (reason) break;
    }
    return this.#sent(account, reason);
  }
  /**
   * Sends one file as WeChat shows it (`as`: image, video or file). Its bytes never come through here: `upload({url, key})`
   * has the device that holds it encrypt it and put it into WeChat's store, and returns the store's name for it; what fails
   * there is thrown. Only the account bound since `boundAt` gets it. `doubt`: no answer came, so it may have arrived.
   */
  async sendFile({ name, size, md5, as }, { ref = null, boundAt, upload }) {
    const account = this.#account, { switches } = this, here = () => account?.token && this.#account === account && account.boundAt === boundAt && this.switches === switches;
    const gone = () => ({ delivered: false, reason: this.switches === switches ? 'unbound' : tr('wechat.stopped') });
    if (!here()) return gone();
    let url, key;
    try {
      key = randomBytes(16).toString('hex'); const filekey = randomBytes(16).toString('hex');
      const place = await this.#post(account.baseUrl, 'getuploadurl', { filekey, media_type: { image: 1, video: 2, file: 3 }[as], to_user_id: account.userId, rawsize: size, rawfilemd5: md5, filesize: cipherSize(size), no_need_thumb: true, aeskey: key }, { token: account.token });
      url = place.upload_full_url || (place.upload_param ? `${WECHAT_CDN}/upload?encrypted_query_param=${encodeURIComponent(place.upload_param)}&filekey=${filekey}` : '');
      if (!wechatHost(url)) throw new Error(refusal(place) || 'no upload address');
    } catch (error) { return { delivered: false, reason: error.name === 'TimeoutError' ? 'timeout' : error.message }; }
    // Requesting the destination can take longer than unbinding or switching the account.
    if (!here()) return gone();
    const param = await upload({ url, key }), encrypted = cipherSize(size); if (!here()) return gone();
    // The interface wants the key's hex digits in Base64, not its bytes.
    const media = { encrypt_query_param: param, aes_key: Buffer.from(key).toString('base64'), encrypt_type: 1 };
    const item = { image: { type: 2, image_item: { media, mid_size: encrypted } }, video: { type: 5, video_item: { media, video_size: encrypted } }, file: { type: 4, file_item: { media, file_name: name, len: String(size) } } }[as];
    const { reason, doubt } = await this.#deliver(account, item, ref);
    // A file is not sent again by itself like a text, so only one that arrived is the last thing sent.
    return reason ? { delivered: false, reason, doubt } : this.#sent(account, null);
  }
  /** One message with one item: `reason` when it was not delivered, `doubt` when no answer says so. */
  async #deliver(account, item, ref) {
    try {
      const reply = await this.#post(account.baseUrl, 'sendmessage', { msg: { from_user_id: '', to_user_id: account.userId, client_id: `workbench-${randomUUID()}`, message_type: 2, message_state: 2,
        item_list: [item], ...(account.contextToken ? { context_token: account.contextToken } : {}) } }, { token: account.token });
      if (reply.ret || !reply.message_id) return { reason: refusal(reply) || 'no message_id', doubt: false };
      if (ref) account.sent = [...account.sent, { id: String(reply.message_id), ref }].slice(-KEEP);
      return { reason: null, doubt: false };
    } catch (error) { return { reason: error.name === 'TimeoutError' ? 'timeout' : error.message, doubt: true }; }
  }
  async #sent(account, reason) {
    await this.#save(account, { sent: account.sent, lastSend: { at: new Date(this.now()).toISOString(), delivered: !reason, ...(reason ? { reason } : {}) } });
    this.onChange(); return { delivered: !reason, reason };
  }
}
