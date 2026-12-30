import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { FILE_NOTICE } from './assistant-matters.mjs';
import { tr } from './i18n.mjs';

/**
 * Pictures, videos and files the assistant sends the user in WeChat (wb device read with "send"), from any device. The device
 * holding a file puts it into WeChat's store itself (src/wechat-media.mjs); Home only follows that and sends the message.
 * A call waits a while for the end. What takes longer goes on without it: the file then simply arrives, and only a failure
 * is told, also after a restart of Home. What became of a file stands in the conversation, so the page, a quote and the
 * assistant's next turn (fileLines) know it. The same file is not sent twice in one turn, nor again while it is on its way.
 */
const STATE = 'assistantReports', PENDING = 'files';
const megabytes = size => size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

export class AssistantFiles {
  /** `query(target, action, input, timeout)` asks a Worker; `say(text, about)` tells the user something outside a turn. */
  constructor({ db, rooms, channel, query, say, change = () => {}, answerMs = 50000, awayMs = 300000, retryMs = 2000, now = () => new Date() }) {
    Object.assign(this, { db, rooms, channel, query, say, change, answerMs, awayMs, retryMs, now }); this.jobs = new Map();
  }

  /** What an earlier process of Home was still sending did not arrive: the devices stop such an upload by themselves. */
  start() {
    const items = this.#pending(); if (!items.length) return;
    this.#keep([]);
    this.#report(items, tr('assistantFiles.interrupted', { files: items.map(item => `${item.device}: ${item.path}`).join('\n') }));
  }
  /** An interrupted transfer can mention a private path. Keep it local if its binding is unknown or has changed. */
  #report(jobs, text) {
    if (jobs.every(job => job.boundAt && this.#current(job))) return this.say(text, FILE_NOTICE);
    this.rooms.assistantNotice({ id: 'notice-' + randomUUID(), text, about: FILE_NOTICE });
    this.change();
  }
  #current(job) {
    const { bound, boundAt } = this.channel.view();
    return bound && boundAt === job.boundAt && !this.#switched(job);
  }
  /** WeChat was switched off since it began, even if it is on again. One read back after a restart carries no count. */
  #switched(job) { return job.switches !== undefined && job.switches !== this.channel.switches; }
  #gone(job) { return new Error(tr(this.#switched(job) ? 'wechat.stopped' : 'assistantFiles.unbound')); }
  #pending() { return this.db.get(STATE, PENDING)?.items || []; }
  #keep(items) { if (items.length) this.db.put(STATE, { id: PENDING, items }); else this.db.remove(STATE, PENDING); }

  /** `slot(work)` gives each device a few uploads at a time; `as` is 'file' to keep the original instead of a picture or video. */
  async send(run, { nodeId, device, scope, path, as = null, slot = work => work() }) {
    const { bound, boundAt } = this.channel.view(); if (!bound) throw new Error(tr(this.channel.view().off ? 'wechat.off' : 'assistantFiles.unbound'));
    const { switches } = this.channel, key = JSON.stringify([nodeId, path, as, boundAt, switches]);
    let job = this.jobs.get(key);
    if (!job) {
      job = { run, boundAt, switches, nodeId, device, scope, path, as, id: randomUUID(), name: basename(String(path).replace(/\\/g, '/')), size: null, sent: 0, late: false };
      this.jobs.set(key, job);
      job.done = slot(() => this.#work(job)).finally(() => { this.jobs.delete(key); if (job.late) this.#keep(this.#pending().filter(item => item.id !== job.id)); });
      job.done.catch(error => {
        if (!job.late) return;
        const text = error.doubt ? error.message : tr('assistantFiles.failed', { name: job.name, device, reason: error.message });
        this.#report([job], text);
      });
    }
    let timer; const waited = new Promise(resolve => { timer = setTimeout(resolve, this.answerMs, null); });
    const result = await Promise.race([job.done, waited]).finally(() => clearTimeout(timer));
    if (result) return result;
    if (!job.late) { job.late = true; this.#keep([...this.#pending(), { id: job.id, device, path, boundAt: job.boundAt }]); }
    return { device, path, name: job.name, ...(job.size === null ? {} : { size: job.size }), sending: true, progress: `${job.size ? Math.floor(job.sent / job.size * 100) : 0}%`, note: tr('assistantFiles.background') };
  }

  async #work(job) {
    if (!this.#current(job)) throw this.#gone(job);
    const ask = (step, input = {}) => this.query({ nodeId: job.nodeId }, 'device_send', { id: job.id, step, ...input }, 20000);
    try {
      const file = await this.#follow(job, ask, await ask('prepare', { scope: job.scope, path: job.path }), 'ready');
      const { path, name, size, md5 } = file, as = job.as || file.as, told = { device: job.device, path, name, size, as };
      Object.assign(job, { name, size, sent: 0 });
      const ref = `sent-${createHash('sha256').update(JSON.stringify([job.run.id, job.nodeId, path, md5, as])).digest('hex').slice(0, 40)}`;
      if (this.db.get('roomMessages', ref)) return { ...told, sent: true, already: true };
      const result = await this.channel.sendFile({ name, size, md5, as }, { ref, boundAt: job.boundAt, upload: async place => (await this.#follow(job, ask, file, 'done', place)).param });
      if (result.doubt) throw Object.assign(new Error(tr('assistantFiles.doubtful', { name, device: job.device, reason: result.reason })), { doubt: true });
      if (!result.delivered) throw new Error(tr('assistantFiles.refused', { reason: result.reason }));
      this.rooms.assistantNotice({ id: ref, about: FILE_NOTICE, text: tr('assistantFiles.sent', { name, size: megabytes(size), device: job.device, path }) }); this.change();
      return { ...told, sent: true };
    } finally { void Promise.resolve().then(() => ask('drop')).catch(() => {}); }
  }
  /** Asks until the device's job is in the state `goal`. A link that drops meanwhile is waited for: the device goes on. */
  async #follow(job, ask, status, goal, place = null) {
    for (let heard = Date.now(); ;) {
      if (!this.#current(job)) throw this.#gone(job);
      if (status.state === goal) return status;
      if (status.state === 'failed') throw new Error(place ? tr('assistantFiles.upload', { device: job.device, reason: status.error }) : status.error);
      if (status.state === 'unknown') throw new Error(tr('assistantFiles.stopped', { device: job.device }));
      if (goal === 'done') job.sent = status.sent || 0;
      // An upload whose request got lost is asked for again.
      try { status = await (place && status.state === 'ready' ? ask('upload', place) : ask('status', { seen: status.state })); heard = Date.now(); }
      catch (error) { if (Date.now() - heard > this.awayMs) throw error; await new Promise(resolve => setTimeout(resolve, this.retryMs)); }
    }
  }
}
