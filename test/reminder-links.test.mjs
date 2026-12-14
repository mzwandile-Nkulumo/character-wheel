import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { roundTime, nextOccurrence, googleCalendarUrl, appleCalendarPath } from '../js/reminders.js';

test('times snap to the nearest 15 minutes and wrap at midnight', () => {
  assert.equal(roundTime('20:07'), '20:00');
  assert.equal(roundTime('20:08'), '20:15');
  assert.equal(roundTime('09:52'), '09:45');
  assert.equal(roundTime('23:55'), '00:00');
  assert.throws(() => roundTime('25:00'));
});

test('next occurrence is today if still ahead, otherwise tomorrow', () => {
  const now = new Date(2026, 11, 14, 19, 30);
  assert.equal(nextOccurrence('20:00', now).getTime(), new Date(2026, 11, 14, 20, 0).getTime());
  assert.equal(nextOccurrence('08:00', now).getTime(), new Date(2026, 11, 15, 8, 0).getTime());
});

test('Google Calendar link is a daily repeating event in the user time zone', () => {
  const url = new URL(googleCalendarUrl('20:00', new Date(2026, 11, 14, 10, 0), 'Africa/Johannesburg'));
  assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(url.searchParams.get('action'), 'TEMPLATE');
  assert.equal(url.searchParams.get('text'), 'Log your LifeForge quests');
  assert.equal(url.searchParams.get('dates'), '20261214T200000/20261214T201500');
  assert.equal(url.searchParams.get('recur'), 'RRULE:FREQ=DAILY');
  assert.equal(url.searchParams.get('ctz'), 'Africa/Johannesburg');
  assert.match(url.searchParams.get('details'), /lifeforge\.web\.app/);
});

test('Apple Calendar link points at a published daily .ics with an alert', () => {
  assert.equal(appleCalendarPath('20:07'), 'reminders/2000.ics');
  assert.equal(appleCalendarPath('06:30'), 'reminders/0630.ics');
  const file = new URL(`../${appleCalendarPath('20:00')}`, import.meta.url);
  assert.ok(existsSync(file), 'run npm run reminders to generate the calendar files');
  const ics = readFileSync(file, 'utf8');
  for (const line of ['BEGIN:VCALENDAR', 'RRULE:FREQ=DAILY', 'DTSTART:20260101T200000', 'TRIGGER:PT0M', 'END:VCALENDAR']) assert.ok(ics.includes(line), line);
  assert.ok(ics.includes('\r\n'), 'iCalendar needs CRLF line endings');
});
