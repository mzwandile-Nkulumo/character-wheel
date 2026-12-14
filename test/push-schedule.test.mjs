import test from 'node:test';
import assert from 'node:assert/strict';
import { slotOf, nextRun, zonedToUtc, planReminder, groupRecipients, groupMessage, endpointOk, reminderMessage } from '../js/push-schedule.js';

const JHB = 'Africa/Johannesburg'; // UTC+2, no daylight saving
const NY = 'America/New_York';
const sub = (o) => ({ time: '20:00', tz: JHB, endpoint: 'https://web.push.apple.com/abc', ...o });

test('local reminder times map to the right UTC instant and 5-minute slot', () => {
  const t = zonedToUtc('2026-12-14', '20:00', JHB);
  assert.equal(new Date(t).toISOString(), '2026-12-14T18:00:00.000Z');
  assert.equal(slotOf(t), (18 * 60) / 5);
  // New York switches to daylight time on 2027-03-14: 08:00 local is 13:00Z before, 12:00Z after
  assert.equal(new Date(zonedToUtc('2027-03-13', '08:00', NY)).toISOString(), '2027-03-13T13:00:00.000Z');
  assert.equal(new Date(zonedToUtc('2027-03-15', '08:00', NY)).toISOString(), '2027-03-15T12:00:00.000Z');
  // 02:30 doesn't exist that night: it resolves forwards instead of failing
  assert.ok(Number.isFinite(zonedToUtc('2027-03-14', '02:30', NY)));
});

test('next run is today if still ahead, otherwise tomorrow', () => {
  const before = Date.parse('2026-12-14T17:00:00Z'); // 19:00 in Johannesburg
  const after = Date.parse('2026-12-14T18:30:00Z');  // 20:30
  assert.equal(new Date(nextRun('20:00', JHB, before)).toISOString(), '2026-12-14T18:00:00.000Z');
  assert.equal(new Date(nextRun('20:00', JHB, after)).toISOString(), '2026-12-15T18:00:00.000Z');
});

test('a due reminder is sent once per local day, then scheduled for tomorrow', () => {
  const at = Date.parse('2026-12-14T18:02:00Z');
  const p = planReminder(sub({}), at);
  assert.equal(p.send, true);
  assert.equal(p.update.last, '2026-12-14');
  assert.equal(p.update.slot, slotOf(Date.parse('2026-12-15T18:00:00Z')));
  assert.equal(planReminder(sub({ last: '2026-12-14' }), at).send, false, 'not twice the same day');
  assert.equal(planReminder(sub({}), Date.parse('2026-12-14T17:55:00Z')).send, false, 'not early');
  assert.equal(planReminder(sub({}), Date.parse('2026-12-14T18:45:00Z')).send, false, 'not more than 30 min late');
});

test('bad subscriptions are switched off instead of sent', () => {
  assert.deepEqual(planReminder(sub({ endpoint: 'https://evil.example/x' }), Date.now()).update, { remind: false, slot: -1 });
  assert.equal(planReminder(sub({ tz: 'Mars/Base' }), Date.now()).send, false);
  assert.equal(endpointOk('https://fcm.googleapis.com/fcm/send/x'), true);
  assert.equal(endpointOk('https://updates.push.services.mozilla.com/wpush/v2/x'), true);
  assert.equal(endpointOk('http://fcm.googleapis.com/x'), false);
  assert.equal(endpointOk('https://fcm.googleapis.com.evil.com/x'), false);
});

test('group alerts go to the other members for a proposal and to the proposer for a vote', () => {
  const members = ['ann', 'bo', 'cy'];
  assert.deepEqual(groupRecipients({ kind: 'proposal', actor: 'ann' }, members, null), ['bo', 'cy']);
  assert.deepEqual(groupRecipients({ kind: 'vote', actor: 'bo' }, members, { by: 'ann' }), ['ann']);
  assert.deepEqual(groupRecipients({ kind: 'vote', actor: 'bo' }, members, null), [], 'withdrawn proposal');
  assert.deepEqual(groupRecipients({ kind: 'proposal', actor: 'zed' }, members, null), [], 'actor not in group');
  const m = groupMessage({ kind: 'proposal', name: 'Run 5k', pid: 'p1' }, 'Ann', { xp: 4 });
  assert.equal(m.body, 'Ann proposed “Run 5k” (+4 XP). Tap to vote.');
  assert.equal(m.tab, 'group');
  assert.equal(reminderMessage('2026-12-14').tab, 'quests');
});
