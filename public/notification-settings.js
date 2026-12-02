import { t } from './i18n.js';

/**
 * Settings → Basic Settings → Phone notifications. The code printed by the relay's push install script is pasted once; event
 * switches apply on change. Inside the Android app (window.WorkbenchApp with enablePush) a row turns notifications on for this
 * phone: Home hands over the read-only subscription and the app keeps its own connection to the push server.
 * The page also tells Home which group chat it shows while visible, so a chat being watched is not notified.
 */
const APP = () => (typeof window !== 'undefined' && window.WorkbenchApp && typeof window.WorkbenchApp.enablePush === 'function') ? window.WorkbenchApp : null;

export function createNotificationSettings({ api, root = document.querySelector('#push-settings') }) {
  if (!root) return { refresh() {} };
  const code = root.querySelector('#push-code'), status = root.querySelector('[data-push-status]'), notice = root.querySelector('[data-push-notice]');
  const remove = root.querySelector('[data-push-remove]'), test = root.querySelector('[data-push-test]');
  const deviceRow = root.querySelector('[data-push-device-row]'), deviceState = root.querySelector('[data-push-device-state]'), device = root.querySelector('[data-push-device]');
  const switches = [...root.querySelectorAll('[data-push-event]')];
  let view = null, busy = false;
  const say = (text, error = false) => { notice.textContent = text || ''; notice.hidden = !text; notice.classList.toggle('is-error', error); };
  const render = () => {
    const on = Boolean(view?.configured);
    status.textContent = on ? t('Set') : t('Not set');
    status.classList.toggle('is-on', on);
    code.placeholder = on ? t('Paste a new code to replace it') : t('Paste the code from the install script');
    remove.hidden = !on; test.disabled = !on;
    for (const input of switches) { input.checked = view?.events?.[input.dataset.pushEvent] !== false; input.disabled = !on; }
    const app = APP();
    deviceRow.hidden = !app;
    if (app) {
      let state = 'off'; try { state = String(app.pushState() || 'off'); } catch {}
      deviceState.textContent = t({ on: 'On', blocked: 'Notifications blocked in Android settings', off: 'Off' }[state] || 'Off');
      device.textContent = t(state === 'on' ? 'Turn off' : 'Turn on');
      device.disabled = !on && state !== 'on';
      device.dataset.state = state;
    }
  };
  async function run(action) {
    if (busy) return; busy = true; say('');
    try { await action(); } catch (error) { say(error.message, true); } finally { busy = false; render(); }
  }
  const save = json => run(async () => { view = await api('/api/notifications', { method: 'POST', json }); });

  code.addEventListener('change', () => {
    const value = code.value.trim();
    if (!value) return;
    void save({ code: value }).then(() => { if (view?.configured && !notice.classList.contains('is-error')) { code.value = ''; say(t('Saved. Send a test notification to check.')); } });
  });
  code.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); code.dispatchEvent(new Event('change')); } });
  remove.addEventListener('click', () => { if (window.confirm(t('Stop sending phone notifications? The push server keeps running.'))) void save({ code: '' }); });
  for (const input of switches) input.addEventListener('change', () => void save({ events: { [input.dataset.pushEvent]: input.checked } }));
  test.addEventListener('click', () => void run(async () => { await api('/api/notifications/test', { method: 'POST', json: {} }); say(t('Test notification sent.')); }));
  device.addEventListener('click', () => void run(async () => {
    const app = APP(); if (!app) return;
    if (device.dataset.state === 'on') { app.disablePush(); return; }
    const subscription = await api('/api/notifications/subscription', { method: 'POST', json: {} });
    app.enablePush(JSON.stringify(subscription));
    // Android may ask for permission first; the app reports back when it has an answer.
    for (const ms of [800, 2500, 6000]) setTimeout(render, ms);
  }));
  window.addEventListener('wb-push-state', render);

  async function refresh() {
    try { view = await api('/api/notifications'); render(); return view; } catch { return null; }
  }
  return { refresh, configured: () => Boolean(view?.configured) };
}

/** Reports the visible group chat every 30 s and on every change; nothing is sent while notifications are not set up. */
export function startPresence({ api, chat, configured }) {
  let id = '';
  try { id = sessionStorage.getItem('agent-workbench.presence-id') || ''; if (!id) { id = crypto.randomUUID().replace(/-/g, ''); sessionStorage.setItem('agent-workbench.presence-id', id); } }
  catch { id = Math.random().toString(36).slice(2, 14).padEnd(12, '0'); }
  let last = '';
  const send = (force = false) => {
    if (!configured()) return;
    const place = document.visibilityState === 'visible' ? chat() : null;
    const body = { clientId: id, visible: Boolean(place), projectId: place?.projectId || null, conversationId: place?.conversationId || null };
    const text = JSON.stringify(body);
    if (!force && text === last) return;
    last = text;
    if (!body.visible && navigator.sendBeacon) { navigator.sendBeacon('/api/notifications/presence', new Blob([text], { type: 'application/json' })); return; }
    void api('/api/notifications/presence', { method: 'POST', json: body }).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => send(true));
  const timer = setInterval(() => send(true), 30000);
  return { changed: () => send(false), stop: () => clearInterval(timer) };
}
