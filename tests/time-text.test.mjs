// One way to write a time on every page: today is the clock alone, this year adds the date, an older one its year.
import test from 'node:test';
import assert from 'node:assert/strict';
import { timeText, clockText, dayText, secondsText, fullTimeText } from '../public/time-text.js';

const now = new Date(2026, 11, 21, 15, 0, 0);

test('a time says no more than is needed to place it', () => {
  assert.equal(timeText(new Date(2026, 11, 21, 9, 5), now), '09:05');
  assert.match(timeText(new Date(2026, 11, 20, 23, 59), now), /^12\/20,? 23:59$/, 'yesterday carries its date');
  assert.match(timeText(new Date(2025, 11, 21, 9, 5), now), /2025.*09:05$|12\/21\/2025,? 09:05$/, 'the same day last year carries its year');
});

test('midnight is 00:00, never 24:00 or 12:00 AM', () => {
  assert.equal(timeText(new Date(2026, 11, 21, 0, 0), now), '00:00');
  assert.equal(clockText(new Date(2026, 11, 21, 0, 7)), '00:07');
  assert.equal(secondsText(new Date(2026, 11, 21, 0, 7, 9)), '00:07:09');
});

test('a day next to a clock names the weekday', () => {
  assert.match(dayText(new Date(2026, 11, 29, 9, 5)), /^(Tue, Dec 29|12\u670829\u65e5 \u5468\u4e8c)$/); assert.equal(dayText(''), '');
});

test('ISO text and milliseconds are read alike; a missing or broken time writes nothing', () => {
  const date = new Date(2026, 11, 21, 9, 5, 7);
  assert.equal(timeText(date.toISOString(), now), timeText(date.getTime(), now));
  assert.match(fullTimeText(date), /2026/);assert.match(fullTimeText(date), /09:05:07$/);
  for (const write of [timeText, clockText, secondsText, fullTimeText]) for (const value of [undefined, null, '', 'not a time']) assert.equal(write(value), '');
});
