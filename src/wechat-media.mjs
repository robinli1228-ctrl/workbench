import { createCipheriv, createHash } from 'node:crypto';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { sniffMedia } from './media-files.mjs';

/**
 * Files for the user's WeChat conversation. The device that holds a file encrypts it and puts it into WeChat's own store
 * itself, so a large video never crosses the link to Home; Home (src/wechat-channel.mjs) asks for the place, keeps the bot's
 * token and sends the message. This half runs on the Worker and knows only one address of WeChat and one key per file.
 */
export const WECHAT_CDN = 'https://novac2c.cdn.weixin.qq.com/c2c';
/** The interface may move the account to another of its own hosts; nothing is ever sent anywhere else. */
export function wechatHost(value) {
  let url = null; try { url = new URL(/^https?:/i.test(value) ? value : `https://${value}`); } catch {}
  return url && url.protocol === 'https:' && !url.username && !url.port && /(^|\.)weixin\.qq\.com$/.test(url.hostname) ? url.origin : null;
}
/** The size after AES-128-ECB with PKCS#7 padding, which always adds at least one byte. */
export const cipherSize = size => (Math.floor(size / 16) + 1) * 16;
/** What WeChat shows as a picture or a video in the chat; everything else arrives as a file. */
const SHOWN = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime']);
export const shownAs = ({ mime, kind }) => SHOWN.has(mime) ? kind : 'file';

const TRIES = 3, CHUNK = 256 * 1024;
const fail = (code, final = false) => Object.assign(new Error(code), { final });
/** `fetch failed` says nothing; its cause does. */
const reasonOf = error => String(error?.cause?.code || error?.cause?.message || error?.message || error).slice(0, 200);

export class WechatUploads {
  /**
   * `open(options)` resolves a path within its scope: {handle, target, info}. Given up are: a file that does not open for
   * `openMs` (a network drive that is away) or gives no first byte for `firstMs` (a cloud folder fetches it whole first), a
   * read that does not move for `stallMs`, and an upload that takes nothing, or gets no answer, for `sendMs`: a slow uplink
   * takes its bytes in large steps. A job nobody asked about for `keepMs` ends.
   */
  constructor({ open, fetch = globalThis.fetch, openMs = 120000, firstMs = 1800000, stallMs = 60000, sendMs = 300000, keepMs = 600000, holdMs = 5000, retryMs = 1500 }) {
    Object.assign(this, { open, fetch, openMs, firstMs, stallMs, sendMs, keepMs, holdMs, retryMs }); this.jobs = new Map(); this.sweep = null;
  }

  /**
   * One request of Home: `prepare` opens and hashes a file, `upload` sends it, `status` waits a moment for the state to
   * leave `seen`, `drop` ends the job. Each answers with the job's state, so a request repeated after a lost link is harmless.
   */
  async handle({ id, step, seen, url, key, ...input }) {
    if (!/^[a-f0-9-]{36}$/.test(id || '')) throw new Error('device_send: invalid_request');
    if (step === 'prepare' && !this.jobs.has(id)) this.#begin(id, input);
    const job = this.jobs.get(id); if (!job) return { state: 'unknown' };
    job.asked = Date.now();
    if (step === 'drop') { this.#drop(id); return { state: 'dropped' }; }
    if (step === 'upload' && job.state === 'ready') void this.#upload(job, url, key);
    if (step === 'status' && job.state === seen || step === 'prepare' && job.state === 'opening') await new Promise(resolve => {
      const done = () => { clearTimeout(timer); job.waiting.delete(done); resolve(); }, timer = setTimeout(done, this.holdMs); job.waiting.add(done);
    });
    const { state, path, name, size, as, md5, sent, param, error } = job;
    return { state, path, name, size, as, md5, sent, param, error };
  }

  #begin(id, input) {
    const job = { state: 'opening', stop: new AbortController(), waiting: new Set(), sent: 0, moved: Date.now(), asked: Date.now() };
    void (async () => {
      const opened = this.open(input).then(file => { job.handle = file.handle; if (job.state !== 'opening' || job.stop.signal.aborted) this.#close(job); return file; });
      const { handle, target, info } = await this.#watched(job, () => opened, this.openMs);
      const head = Buffer.alloc(64), { bytesRead } = await this.#watched(job, () => handle.read(head, 0, 64, 0), this.firstMs);
      Object.assign(job, { path: target, name: basename(target), size: info.size, as: shownAs(sniffMedia(head.subarray(0, bytesRead), target)) });
      this.#to(job, 'hashing'); void this.#hash(job);
    })().catch(error => this.#to(job, 'failed', { error: reasonOf(error) }));
    this.jobs.set(id, job);
    this.sweep ||= setInterval(() => { for (const [key, item] of this.jobs) if (Date.now() - item.asked > this.keepMs) this.#drop(key); }, 60000).unref();
  }
  #to(job, state, more = {}) {
    Object.assign(job, more, { state }); for (const done of [...job.waiting]) done();
    if (['done', 'failed'].includes(state)) this.#close(job);
  }
  #close(job) { const { handle } = job; job.handle = null; void handle?.close().catch(() => {}); }
  #drop(id) {
    const job = this.jobs.get(id); if (!job) return;
    this.jobs.delete(id); job.stop.abort(fail('stopped', true)); for (const done of [...job.waiting]) done(); this.#close(job);
    if (!this.jobs.size) { clearInterval(this.sweep); this.sweep = null; }
  }

  /** The file's bytes up to the size it had when it was opened: a log that grows meanwhile is sent as it was then. */
  async *#bytes(job) {
    job.sent = 0; job.moved = Date.now(); if (!job.size) return;
    // A stream that is destroyed closes the file with it, whatever autoClose says; the next try still needs it.
    const stream = job.handle.createReadStream({ start: 0, end: job.size - 1, autoClose: false, highWaterMark: CHUNK });
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) { yield chunk; job.sent += chunk.length; job.moved = Date.now(); }
  }
  /** Runs `work(signal)` until it ends, the job is dropped, or nothing has moved for `limit`. */
  async #watched(job, work, limit) {
    const stall = new AbortController(), signal = AbortSignal.any([job.stop.signal, stall.signal]); job.moved = Date.now();
    const watch = setInterval(() => { if (Date.now() - job.moved > limit) stall.abort(fail('stalled')); }, Math.min(5000, limit / 2));
    const ended = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    try { return await Promise.race([work(signal), ended]); } finally { clearInterval(watch); }
  }
  async #hash(job) {
    try {
      const hash = createHash('md5');
      await this.#watched(job, async () => { for await (const chunk of this.#bytes(job)) hash.update(chunk); }, this.stallMs);
      if (job.sent !== job.size) throw fail('changed_while_reading');
      this.#to(job, 'ready', { md5: hash.digest('hex'), sent: 0 });
    } catch (error) { this.#to(job, 'failed', { error: reasonOf(error) }); }
  }
  async #upload(job, url, key) {
    if (!wechatHost(url) || !/^[0-9a-f]{32}$/.test(key || '')) return this.#to(job, 'failed', { error: 'invalid address' });
    this.#to(job, 'uploading');
    for (let tries = 1; ; tries++) {
      try { const param = await this.#watched(job, signal => this.#post(job, url, key, signal), this.sendMs); return this.#to(job, 'done', { param }); }
      catch (error) {
        if (error.final || tries >= TRIES || job.stop.signal.aborted) return this.#to(job, 'failed', { error: reasonOf(error) });
        await new Promise(resolve => setTimeout(resolve, this.retryMs * tries));
      }
    }
  }
  /** One try. WeChat's store wants the length beforehand, answers 200 and names the file in a header; a 4xx is its last word. */
  async #post(job, url, key, signal) {
    const cipher = createCipheriv('aes-128-ecb', Buffer.from(key, 'hex'), null), hash = createHash('md5'), bytes = this.#bytes(job); let broken = null;
    const body = Readable.from((async function* () {
      for await (const chunk of bytes) { hash.update(chunk); const part = cipher.update(chunk); if (part.length) yield part; }
      if (hash.digest('hex') !== job.md5) throw broken = fail('changed_while_reading', true);
      yield cipher.final();
    })());
    let response;
    try { response = await this.fetch(url, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/octet-stream', 'content-length': String(cipherSize(job.size)) }, body, duplex: 'half', signal }); }
    catch (error) { throw broken || error; } finally { body.destroy(); }
    const param = response.headers.get('x-encrypted-param'), said = response.headers.get('x-error-message'); void response.body?.cancel().catch(() => {});
    if (response.status !== 200 || !param) throw fail(`HTTP ${response.status}${said ? ` ${said}` : ''}`, response.status >= 400 && response.status < 500);
    return param;
  }
}
