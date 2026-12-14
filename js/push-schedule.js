// Push reminder timing and messages, shared by the app (to file a subscription) and the
// Cloudflare Worker (to decide what to send). No I/O here, so it is unit-tested directly.
//
// A subscription document pushSubs/{uid}_{hash} holds one device's push endpoint and choices:
//   { uid, endpoint, p256dh, auth, remind, groups, time 'HH:MM', tz 'Area/City', slot, last 'YYYY-MM-DD', testAt, at }
// `slot` is the UTC 5-minute bucket (0..287) of the next reminder, so each run reads only the
// subscriptions that are due. After a reminder the slot is recomputed from the time zone, which
// keeps it right across daylight-saving changes.

const DAY = 86400000;
const BUCKET = 300000;
export const SLOTS = DAY / BUCKET;

export const slotOf = (ms) => Math.floor((((ms % DAY) + DAY) % DAY) / BUCKET);
export const validTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const minutesOf = (time) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };

export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Local calendar date and minute-of-day at `ms` in `tz`.
export function localParts(ms, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

function offsetMs(ms, tz) {
  const p = localParts(ms, tz);
  const [y, mo, d] = p.date.split('-').map(Number);
  return Date.UTC(y, mo - 1, d) + p.minutes * 60000 - Math.floor(ms / 60000) * 60000;
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// The UTC instant of a local wall-clock time. Times skipped by a clock change resolve forwards.
export function zonedToUtc(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d) + minutesOf(time) * 60000;
  const first = guess - offsetMs(guess, tz);
  return guess - offsetMs(first, tz);
}

// Next reminder strictly after `after`.
export function nextRun(time, tz, after) {
  const today = localParts(after, tz).date;
  for (let n = 0; n < 3; n++) {
    const t = zonedToUtc(addDays(today, n), time, tz);
    if (t > after) return t;
  }
  return after + DAY;
}

// Only real browser push services. Anything else would let a user make the server call
// arbitrary URLs.
const PUSH_HOST = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)\//;
export const endpointOk = (url) => typeof url === 'string' && url.length < 700 && PUSH_HOST.test(url);

const REMINDERS = [
  'Your quests are waiting. Log today’s progress and watch your character grow.',
  'Training check-in: what did you level up today?',
  'A few taps keeps your streak alive. Log today’s quests.',
  'Every quest is XP. Log what you did today.',
];

export function reminderMessage(date) {
  const n = Number(date.replace(/-/g, '')) % REMINDERS.length;
  return { title: 'LifeForge', body: REMINDERS[n], tab: 'quests', tag: 'daily-reminder' };
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, max);

export function groupMessage(event, actorName, proposal) {
  const who = clean(actorName, 40) || 'A member';
  const what = clean(event.name, 40) || 'a quest';
  if (event.kind === 'proposal') {
    const xp = proposal && Number.isInteger(proposal.xp) ? ` (+${proposal.xp} XP)` : '';
    return { title: 'New quest to vote on', body: `${who} proposed “${what}”${xp}. Tap to vote.`, tab: 'group', tag: `vote-${clean(event.pid, 60)}` };
  }
  return { title: 'New vote on your quest', body: `${who} voted on “${what}”.`, tab: 'group', tag: `votes-${clean(event.pid, 60)}` };
}

export const TEST_MESSAGE = { title: 'Notifications are on', body: 'LifeForge will remind you here. Tap to open.', tab: 'sheet', tag: 'test' };

// Decide what to do with one due subscription at `now`.
// Returns { send, update }: update is a partial document.
export function planReminder(sub, now) {
  if (!validTime(sub.time) || !validTz(sub.tz) || !endpointOk(sub.endpoint)) return { send: false, update: { remind: false, slot: -1 } };
  const local = localParts(now, sub.tz);
  const late = local.minutes - minutesOf(sub.time);
  const slot = slotOf(nextRun(sub.time, sub.tz, now));
  // Within 30 minutes after the chosen time and not yet reminded today.
  if (late >= 0 && late < 30 && sub.last !== local.date) return { send: true, update: { slot, last: local.date } };
  return { send: false, update: { slot } };
}

// Who should hear about a group event: everyone else for a new proposal, the proposer for a vote.
export function groupRecipients(event, memberIds, proposal) {
  const ids = new Set(memberIds);
  if (!event || !ids.has(event.actor)) return [];
  if (event.kind === 'proposal') return [...ids].filter((u) => u !== event.actor);
  if (event.kind === 'vote') return proposal && proposal.by !== event.actor && ids.has(proposal.by) ? [proposal.by] : [];
  return [];
}
