// Floating local time keeps a daily reminder at the chosen hour across clock changes.
export const validTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function reminderCalendar(time, profileId, now = new Date()) {
  if (!validTime(time) || !/^[\w-]{1,60}$/.test(profileId)) throw new Error('Invalid reminder');
  const [hours, minutes] = time.split(':').map(Number);
  const start = new Date(now);
  start.setHours(hours, minutes, 0, 0);
  if (start <= now) start.setDate(start.getDate() + 1);
  const two = (n) => String(n).padStart(2, '0');
  const day = `${start.getFullYear()}${two(start.getMonth() + 1)}${two(start.getDate())}`;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LifeForge//Daily Reminder//EN',
    'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:daily-${profileId}@lifeforge.web.app`,
    `DTSTAMP:${stamp}`, `DTSTART:${day}T${time.replace(':', '')}00`, 'DURATION:PT5M',
    'RRULE:FREQ=DAILY', 'SUMMARY:Log your LifeForge quests', 'URL:https://lifeforge.web.app/',
    'TRANSP:TRANSPARENT', 'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY',
    'DESCRIPTION:Time to log your LifeForge quests.', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
