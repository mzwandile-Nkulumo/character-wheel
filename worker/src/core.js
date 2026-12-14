// What the push Worker does, independent of Cloudflare so it can run in tests.
//   reminders(): every 5 minutes, send due daily reminders.
//   sweep():     send group alerts for new proposal/vote activity (cron, or right after an app nudge).
//   test():      send a test notification to a device that just asked for one.
import { SLOTS, slotOf, planReminder, reminderMessage, groupMessage, groupRecipients, endpointOk, TEST_MESSAGE } from '../../js/push-schedule.js';

// 410 means the browser dropped the subscription. Push services also answer 404 for a brand-new
// subscription that hasn't propagated yet, so 404 only counts once the subscription is an hour old.
const gone = (status, sub, now = Date.now()) => status === 410 || (status === 404 && now - (sub?.at || 0) > 3600000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_EVENTS = 10;      // keeps one run within the free plan's subrequest budget
const SWEEP_GAP = 1000;     // ms between sweeps (duplicates are prevented by the conditional write)

export async function reminders({ fs, send, now = Date.now(), log = () => {} }) {
  const cur = slotOf(now);
  const slots = [cur, (cur + SLOTS - 1) % SLOTS, (cur + SLOTS - 2) % SLOTS]; // tolerate a late run
  const subs = await fs.query(null, 'pushSubs', { filters: [['remind', 'EQUAL', true], ['slot', 'IN', slots]] });
  const seen = new Set();
  let sent = 0;
  for (const doc of subs) {
    const sub = doc.data;
    const plan = planReminder(sub, now);
    if (plan.send && !seen.has(sub.endpoint)) {
      seen.add(sub.endpoint);
      const status = await send(sub, reminderMessage(plan.update.last), { urgency: 'high', ttl: 7200 }).catch((e) => { log('reminder error', e.message); return 0; });
      if (gone(status, sub, now)) { await fs.remove(doc.path); continue; }
      if (status >= 200 && status < 300) sent++;
      else { log('reminder failed', doc.path, status); delete plan.update.last; plan.update.slot = sub.slot; } // retry next run
    }
    await fs.update(doc.path, plan.update);
  }
  return { checked: subs.length, sent };
}

// Group alerts, at most once per event: the run first claims a watermark on pushState/sweep
// (a conditional write, so two overlapping runs can't both send), then sends.
export async function sweep({ fs, send, now = Date.now(), log = () => {} }) {
  const state = await fs.get('pushState/sweep');
  if (!state) { await fs.update('pushState/sweep', { since: new Date(now).toISOString(), ran: now }, { mustExist: false }); return { sent: 0, started: true }; }
  if (now - (state.data.ran || 0) < SWEEP_GAP) return { sent: 0, skipped: true };
  const events = await fs.query(null, 'activity', {
    group: true, filters: [['at', 'GREATER_THAN', { timestamp: state.data.since }]], orderBy: 'at', limit: MAX_EVENTS,
  });
  const since = events.length ? events[events.length - 1].data.at : state.data.since;
  try {
    await fs.update('pushState/sweep', { since, ran: now }, { ifUpdateTime: state.updateTime });
  } catch { return { sent: 0, skipped: true }; } // another run got there first

  let sent = 0;
  const seen = new Set();
  for (const ev of events) {
    const gid = ev.path.split('/')[1];
    const e = ev.data;
    if (!['proposal', 'vote'].includes(e.kind) || typeof e.pid !== 'string') continue;
    const [members, proposal] = await Promise.all([
      fs.query(`groups/${gid}`, 'members', { select: ['name'] }),
      fs.get(`groups/${gid}/proposals/${e.pid}`),
    ]);
    const ids = members.map((m) => m.path.split('/').pop());
    const to = groupRecipients(e, ids, proposal?.data);
    if (!to.length) continue;
    const actor = members.find((m) => m.path.endsWith(`/${e.actor}`))?.data.name;
    const message = groupMessage(e, actor, proposal?.data);
    for (let i = 0; i < to.length; i += 30) {
      const subs = await fs.query(null, 'pushSubs', { filters: [['groups', 'EQUAL', true], ['uid', 'IN', to.slice(i, i + 30)]] });
      for (const doc of subs) {
        const sub = doc.data;
        const key = `${sub.endpoint}|${message.tag}`;
        if (!endpointOk(sub.endpoint) || seen.has(key)) continue;
        seen.add(key);
        const status = await send(sub, message, { urgency: 'high', ttl: 3 * 86400 }).catch((err) => { log('group error', err.message); return 0; });
        if (gone(status, sub, now)) await fs.remove(doc.path);
        else if (status >= 200 && status < 300) sent++;
        else log('group push failed', doc.path, status);
      }
    }
  }
  return { events: events.length, sent };
}

// The device proves it owns the subscription by knowing its (secret) endpoint URL.
export async function test({ fs, send, id, endpoint, now = Date.now() }) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(id) || !endpointOk(endpoint)) return { ok: false, why: 'bad request' };
  const doc = await fs.get(`pushSubs/${id}`);
  const sub = doc?.data;
  if (!sub || sub.endpoint !== endpoint) return { ok: false, why: 'unknown device' };
  if (!Number.isInteger(sub.testAt) || Math.abs(now - sub.testAt) > 120000 || sub.testedAt === sub.testAt) return { ok: false, why: 'no test requested' };
  await fs.update(doc.path, { testedAt: sub.testAt });
  let status = await send(sub, TEST_MESSAGE, { urgency: 'high', ttl: 600 });
  for (let i = 0; i < 2 && status === 404; i++) { await wait(4000); status = await send(sub, TEST_MESSAGE, { urgency: 'high', ttl: 600 }); }
  if (gone(status, sub, now)) { await fs.remove(doc.path); return { ok: false, why: 'subscription expired' }; }
  return { ok: status >= 200 && status < 300, status };
}
