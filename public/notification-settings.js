import { t } from './i18n.js';

/**
 * Settings → Plugins → Phone notifications. The code printed by the relay's push install script is pasted once; event
 * switches apply on change. Inside the Android app (window.WorkbenchApp with enablePush) a row turns notifications on for this
 * phone: Home hands over the read-only subscription and the app keeps its own connection to the push server.
 * The page also tells Home which group chat or session it shows while visible, so one being watched is not notified.
 */
const APP = () => (typeof window !== 'undefined' && window.WorkbenchApp && typeof window.WorkbenchApp.enablePush === 'function') ? window.WorkbenchApp : null;

export function createNotificationSettings({ api, enabled = () => true, root = document.querySelector('#push-settings') }) {
  if (!root) return { refresh() {}, sync() {} };
  const code = root.querySelector('#push-code'), status = root.querySelector('[data-push-status]'), notice = root.querySelector('[data-push-notice]');
  const remove = root.querySelector('[data-push-remove]');
  const deviceRow = root.querySelector('[data-push-device-row]'), deviceState = root.querySelector('[data-push-device-state]'), device = root.querySelector('[data-push-device]');
  const switches = [...root.querySelectorAll('[data-push-event]')];
  let view = null, queue = Promise.resolve();
  const say = (text, error = false) => { notice.textContent = text || ''; notice.hidden = !text; notice.classList.toggle('is-error', error); };
  const render = () => {
    const on = Boolean(view?.configured);
    status.textContent = on ? t('Set') : t('Not set');
    status.classList.toggle('is-on', on);
    code.placeholder = on ? t('Paste a new code to replace it') : t('Paste the code from the install script');
    remove.hidden = !on;
    for (const input of switches) { input.checked = view?.events?.[input.dataset.pushEvent] !== false; input.disabled = !on; }
    const app = APP();
    deviceRow.hidden = !app;
    if (app) {
      let state = 'off'; try { state = String(app.pushState() || 'off'); } catch {}
      deviceState.textContent = t({ on: 'On', blocked: 'Notifications blocked in Android settings', refused: 'The push server refused this phone; turn it on again', off: 'Off' }[state] || 'Off');
      device.textContent = t(state === 'on' ? 'Turn off' : 'Turn on');
      device.disabled = !on && state !== 'on';
      device.dataset.state = state;
    }
  };
  // Actions run one after another; one made while another runs waits for it instead of being dropped. Resolves true on success.
  function run(action) {
    const next = queue.then(async () => {
      say('');
      try { await action(); return true; } catch (error) { say(error.message, true); return false; } finally { render(); }
    });
    queue = next.catch(() => {});
    return next;
  }
  const save = json => run(async () => { view = await api('/api/notifications', { method: 'POST', json }); });

  code.addEventListener('change', () => {
    const value = code.value.trim();
    if (!value) return;
    void save({ code: value }).then(saved => { if (saved && code.value.trim() === value) { code.value = ''; say(t('Saved')); } });
  });
  code.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); code.dispatchEvent(new Event('change')); } });
  remove.addEventListener('click', () => { if (window.confirm(t('Stop sending phone notifications? The push server keeps running.'))) void save({ code: '' }); });
  for (const input of switches) input.addEventListener('change', () => void save({ events: { [input.dataset.pushEvent]: input.checked } }));
  device.addEventListener('click', () => void run(async () => {
    const app = APP(); if (!app) return;
    if (device.dataset.state === 'on') { app.disablePush(); return; }
    const subscription = await api('/api/notifications/subscription', { method: 'POST', json: {} });
    app.enablePush(JSON.stringify(subscription));
    // Android may ask for permission first; the app reports back when it has an answer.
    for (const ms of [800, 2500, 6000]) setTimeout(render, ms);
  }));
  window.addEventListener('wb-push-state', render);

  // Nothing is asked of Home while the plugin is off.
  async function refresh() {
    if (!enabled()) return null;
    try { view = await api('/api/notifications'); render(); return view; } catch { return null; }
  }
  // A code pasted on another device is noticed here within five minutes (the page then starts reporting what it shows).
  setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 300000);
  /** Called with each page state: once the plugin is on, here or on another page, its settings are read. */
  let on = false;
  function sync() { const was = on; on = enabled(); if (on && !was) void refresh(); }
  return { refresh, sync, configured: () => enabled() && Boolean(view?.configured) };
}

const IDLE_MS = 180000;
/** Reports the visible group chat or CLI session every 30 s and on every change; nothing is sent while neither phone notifications nor WeChat are set up. */
export function startPresence({ api, chat, configured }) {
  // One id per page load: a duplicated tab copies sessionStorage, so an id kept there would make two tabs one.
  const id = (globalThis.crypto?.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 32).padEnd(12, '0');
  let last = '', touched = Date.now();
  const send = (force = false) => {
    if (!configured()) return;
    // A page left open with nobody at it is not being read.
    const place = document.visibilityState === 'visible' && Date.now() - touched < IDLE_MS ? chat() : null;
    const body = { clientId: id, visible: Boolean(place), projectId: place?.projectId || null, conversationId: place?.conversationId || null, ...(place?.session ? { session: place.session } : {}) };
    const text = JSON.stringify(body);
    if (!force && text === last) return;
    last = text;
    // keepalive lets the "hidden" report finish while the page goes to the background, with the page's own credentials.
    void api('/api/notifications/presence', { method: 'POST', json: body, keepalive: true }).catch(() => {});
  };
  const touch = () => { const back = Date.now() - touched >= IDLE_MS; touched = Date.now(); if (back) send(); };
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) document.addEventListener(type, touch, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { touched = Date.now(); send(true); });
  const timer = setInterval(() => send(true), 30000);
  return { changed: () => send(false), stop: () => clearInterval(timer) };
}

/**
 * Report after rendering. A failed write retries on the next state refresh; identical writes do not keep Home busy. What is
 * read while a report is on its way goes out right after it: on a slow link that is the usual case.
 */
export function createChatReadReporter({api, snapshot, changed}) {
  let last, sending = false, again = false;
  return async function report() {
    const receipt = snapshot();
    if (!receipt) { last = undefined; return; }
    if (sending) { again = true; return; }
    const key = JSON.stringify(receipt);
    if (key === last) return;
    sending = true;
    try {
      await api('/api/notifications/desktop/read', {method:'POST', json:receipt});
      last = key;
      changed();
    } catch { /* A later foreground refresh retries this receipt. */ }
    finally { sending = false; }
    if (again) { again = false; await report(); }
  };
}

/** An installed Mac workspace receives Home reminders even without a phone or relay subscription. */
export function createDesktopAttention({ api, openChat, openSession, sessionInView = () => null }) {
  // A red dot at the top left (on the app icon; on phones on the project button) opens the list while something waits.
  const dots = [...document.querySelectorAll('[data-attention-dot]')];
  const supported = /Mac/.test(navigator.platform) && matchMedia('(display-mode: standalone)').matches
    && !document.documentElement.dataset.share && typeof navigator.setAppBadge === 'function';
  if (!dots.length || document.documentElement.dataset.share || (!supported && !APP())) return { refresh() {}, viewed() {} };
  const dialog = document.querySelector('#desktop-attention-dialog');
  const list = dialog.querySelector('[data-desktop-items]'), status = dialog.querySelector('[data-desktop-status]');
  let busy = false, snapshot, lastCount, waiting = [];
  const inView = item => { const here = item.kind === 'failure' && item.sessionId ? sessionInView() : null; return Boolean(here) && ['nodeId', 'runtime', 'sessionId'].every(name => item[name] === here[name]); };
  function action(label, click) {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'secondary'; el.textContent = t(label);
    el.onclick = async () => { try { await click(); } catch (error) { status.textContent = error.message; } };
    return el;
  }
  function render(items) {
    const next = JSON.stringify(items);
    if (snapshot === next) return;
    snapshot = next;
    const count = items.length;
    const label = `${t('Needs your attention')} · ${count}`;
    for (const dot of dots) { dot.hidden = count === 0; dot.setAttribute('aria-label', label); dot.title = label; }
    list.replaceChildren();
    if (!count) list.textContent = t('Nothing needs your attention.');
    for (const item of items) {
      const row = document.createElement('article'), details = document.createElement('div');
      const title = document.createElement('strong'), text = document.createElement('p');
      title.textContent = [item.chat, item.role].filter(Boolean).join(' · ');
      text.textContent = item.text; details.append(title, text); row.append(details);
      if (item.projectId || item.sessionId) row.append(action('Open', async () => { dialog.close(); await (item.sessionId ? openSession : openChat)(item); }));
      if (item.kind !== 'approval') row.append(action('Acknowledge reminder', async () => {
        await api('/api/notifications/desktop/ack', { method: 'POST', json: { ids: [item.id] } });
        await refresh();
      }));
      list.append(row);
    }
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      let items = await api('/api/notifications/desktop');
      // A failed reply on the Sessions page is read once its session is on screen; a question there is not answered by looking.
      const read = items.filter(inView);
      if (read.length) items = await api('/api/notifications/desktop/ack', { method: 'POST', json: { ids: read.map(item => item.id) } });
      waiting = items;
      render(items);
      if (supported && lastCount !== items.length) {
        if (items.length) await navigator.setAppBadge(items.length); else await navigator.clearAppBadge();
        lastCount = items.length;
      }
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; }
  }
  for (const dot of dots) dot.addEventListener('click', event => { event.stopPropagation(); status.textContent = ''; dialog.showModal(); void refresh(); });
  /** Another session is on screen: ask again only when that takes something off the list. */
  return { refresh, viewed: () => { if (waiting.some(inView)) void refresh(); } };
}
