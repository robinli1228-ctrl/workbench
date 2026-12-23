import { t } from './i18n.js';
import { fullTimeText, timeText } from './time-text.js';

/** "12s", "3m 12s", "1h 05m": compact enough to sit after a status label. */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  if (h) return t('{h}h {m}m', { h, m: String(m).padStart(2, '0') });
  if (m) return t('{m}m {s}s', { m, s: String(s).padStart(2, '0') });
  return t('{s}s', { s });
}

/** A span that the shared ticker keeps current; it only exists while a run is actually executing. */
export function elapsedEl(create, startedAt, className = 'elapsed-time') {
  const start = Date.parse(startedAt || '');
  if (!Number.isFinite(start)) return null;
  const el = create('span', className, formatElapsed(Date.now() - start));
  el.dataset.startedAt = String(start);
  el.title = t('Running since {time}', { time: fullTimeText(start) });
  return el;
}

let timer = 0, day = new Date().toDateString();
/** One interval for the whole page; it idles while no timer is visible or the tab is hidden. */
export function startElapsedTicker() {
  if (timer) return;
  timer = setInterval(() => {
    if (document.hidden) return;
    // A time of today shows the clock only, so a page left open over midnight gets its dates back.
    const today = new Date().toDateString();
    if (today !== day) { day = today; for (const el of document.querySelectorAll('.chat-message-header time[datetime], .native-session-time[data-at]')) el.textContent = timeText(el.dateTime || el.dataset.at); }
    for (const el of document.querySelectorAll('[data-started-at]')) el.textContent = formatElapsed(Date.now() - Number(el.dataset.startedAt));
  }, 1000);
}
