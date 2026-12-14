// Daily reminders live in the user's own calendar app, which notifies reliably even when
// LifeForge is closed and needs no server.
// - Device calendar: a static .ics file per 15-minute slot (reminders/HHMM.ics), opened by the
//   default calendar app (iOS shows its native "Add to Calendar" sheet; alert at the exact time).
// - Google Calendar: a pre-filled "new event" link, the fallback when nothing handles .ics.
export const validTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const TITLE = 'Log your LifeForge quests';
const DETAILS = 'Open LifeForge and log what you did today: https://lifeforge.web.app/';
const two = (n) => String(n).padStart(2, '0');

// Calendar files are prepared for every 15 minutes; other times round to the nearest slot.
export function roundTime(time) {
  if (!validTime(time)) throw new Error('Invalid reminder');
  const [h, m] = time.split(':').map(Number);
  const total = (Math.round((h * 60 + m) / 15) * 15) % 1440;
  return `${two(Math.floor(total / 60))}:${two(total % 60)}`;
}

// Next local occurrence of `time` after `now`, as a Date.
export function nextOccurrence(time, now = new Date()) {
  if (!validTime(time)) throw new Error('Invalid reminder');
  const [hours, minutes] = time.split(':').map(Number);
  const start = new Date(now);
  start.setHours(hours, minutes, 0, 0);
  if (start <= now) start.setDate(start.getDate() + 1);
  return start;
}

const stampOf = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}T${two(d.getHours())}${two(d.getMinutes())}00`;

export function googleCalendarUrl(time, now = new Date(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const start = nextOccurrence(time, now);
  const end = new Date(start.getTime() + 15 * 60000);
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: TITLE, details: DETAILS,
    dates: `${stampOf(start)}/${stampOf(end)}`, recur: 'RRULE:FREQ=DAILY',
  });
  if (tz) q.set('ctz', tz);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export const calendarFilePath = (time) => `reminders/${roundTime(time).replace(':', '')}.ics`;

// iCalendar text: floating local time, daily, with an alert at the start time.
export function reminderCalendar(time, id, now = new Date()) {
  if (!validTime(time) || !/^[\w-]{1,60}$/.test(id)) throw new Error('Invalid reminder');
  const start = nextOccurrence(time, now);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LifeForge//Daily Reminder//EN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:daily-${id}@lifeforge.web.app`,
    `DTSTAMP:${stamp}`, `DTSTART:${stampOf(start)}`, 'DURATION:PT15M',
    'RRULE:FREQ=DAILY', `SUMMARY:${TITLE}`, `DESCRIPTION:${DETAILS}`, 'URL:https://lifeforge.web.app/',
    'TRANSP:TRANSPARENT', 'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY',
    `DESCRIPTION:${TITLE}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
