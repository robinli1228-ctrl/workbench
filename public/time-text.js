import { dateLocale } from './i18n.js';

/**
 * One way to write a time on every page: today as "15:04", this year as "12/20 15:04", an older one with its year. The full
 * time belongs in the tooltip. Building a formatter is far slower than using one, so one per locale and shape is kept.
 */
const DATE = { month: '2-digit', day: '2-digit' }, CLOCK = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, YEAR = { year: 'numeric' }, SECOND = { second: '2-digit' };
const SHAPES = { clock: CLOCK, seconds: { ...CLOCK, ...SECOND }, date: { ...DATE, ...CLOCK }, year: { ...YEAR, ...DATE, ...CLOCK }, full: { ...YEAR, ...DATE, ...CLOCK, ...SECOND }, day: { month: 'short', day: 'numeric', weekday: 'short' } };
const formats = new Map();
function write(date, shape) {
  const locale = dateLocale(), key = `${locale}|${shape}`;
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat(locale, SHAPES[shape]));
  return formats.get(key).format(date);
}
const dateOf = value => { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? date : null; };

export function timeText(value, now = new Date()) {
  const date = dateOf(value); if (!date) return '';
  return write(date, date.toDateString() === now.toDateString() ? 'clock' : date.getFullYear() === now.getFullYear() ? 'date' : 'year');
}
/** The clock alone, for rows that sit under a date line. */
export const clockText = value => { const date = dateOf(value); return date ? write(date, 'clock') : ''; };
/** Date and weekday, next to a clock that shows the time now. */
export const dayText = value => { const date = dateOf(value); return date ? write(date, 'day').replace(/\u65e5(?=\u5468)/, '\u65e5 ') : ''; };
/** Clock with seconds, for steps of a run. */
export const secondsText = value => { const date = dateOf(value); return date ? write(date, 'seconds') : ''; };
/** Everything, for tooltips. */
export const fullTimeText = value => { const date = dateOf(value); return date ? write(date, 'full') : ''; };
