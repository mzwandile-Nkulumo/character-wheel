// Writes reminders/HHMM.ics for every 15 minutes of the day: node tools/make-reminders.mjs
// The app links to these so iPhones open the native "Add to Calendar" sheet in one tap.
import { mkdirSync, writeFileSync } from 'node:fs';
import { reminderCalendar } from '../js/reminders.js';

const dir = new URL('../reminders/', import.meta.url);
mkdirSync(dir, { recursive: true });
// A fixed past start date: the series repeats daily from there, so the file never goes stale.
const base = new Date(2026, 0, 1, 0, 0);
let n = 0;
for (let m = 0; m < 1440; m += 15) {
  const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const ics = reminderCalendar(time, time.replace(":", ""), base)
    .replace(/DTSTAMP:\d{8}T\d{6}Z/, 'DTSTAMP:20260101T000000Z');
  writeFileSync(new URL(`${time.replace(':', '')}.ics`, dir), ics);
  n++;
}
console.log(`${n} reminder calendars written`);
