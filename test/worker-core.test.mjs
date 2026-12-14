import test from 'node:test';
import assert from 'node:assert/strict';
import { test as testPush, reminders } from '../worker/src/core.js';
import { slotOf } from '../js/push-schedule.js';

// In-memory stand-in for the Firestore REST client (only what core.js uses).
function memoryFs(docs) {
  const db = new Map(Object.entries(docs));
  return {
    db,
    async get(path) { return db.has(path) ? { path, data: db.get(path), updateTime: 't' } : null; },
    async query(_parent, col, { filters = [] } = {}) {
      return [...db].filter(([p]) => p.startsWith(`${col}/`)).filter(([, d]) => filters.every(([f, op, v]) => (op === 'IN' ? v.includes(d[f]) : d[f] === v)))
        .map(([path, data]) => ({ path, data }));
    },
    async update(path, data) { db.set(path, { ...db.get(path), ...data }); },
    async remove(path) { db.delete(path); },
  };
}
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';
const base = { uid: 'u', endpoint: ENDPOINT, p256dh: 'k', auth: 'a', remind: true, groups: true, time: '20:00', tz: 'Africa/Johannesburg' };

test('a test push to a just-created subscription retries through a brief 404', async () => {
  const now = Date.now();
  const fs = memoryFs({ 'pushSubs/u_x': { ...base, at: now, testAt: now } });
  const answers = [404, 201];
  const r = await testPush({ fs, send: async () => answers.shift(), id: 'u_xxxxxxxxxx', endpoint: ENDPOINT, now }).catch((e) => e);
  assert.equal(r.why, 'unknown device', 'id must match the stored document');
  const fs2 = memoryFs({ 'pushSubs/u_xxxxxxxxxx': { ...base, at: now, testAt: now } });
  const r2 = await testPush({ fs: fs2, send: async () => answers.shift() ?? 201, id: 'u_xxxxxxxxxx', endpoint: ENDPOINT, now });
  assert.equal(r2.ok, true);
  assert.ok(fs2.db.has('pushSubs/u_xxxxxxxxxx'), 'subscription kept');
  const again = await testPush({ fs: fs2, send: async () => 201, id: 'u_xxxxxxxxxx', endpoint: ENDPOINT, now });
  assert.equal(again.ok, false, 'one test per request');
});

test('a test needs the secret endpoint, not just the id', async () => {
  const now = Date.now();
  const fs = memoryFs({ 'pushSubs/u_xxxxxxxxxx': { ...base, at: now, testAt: now } });
  const r = await testPush({ fs, send: async () => 201, id: 'u_xxxxxxxxxx', endpoint: 'https://fcm.googleapis.com/fcm/send/other', now });
  assert.equal(r.ok, false);
});

test('reminders drop a subscription only when it is really gone', async () => {
  const now = Date.parse('2026-12-14T18:02:00Z'); // 20:02 in Johannesburg
  const slot = slotOf(now);
  const fresh = { ...base, slot, at: now - 60000 };
  const old = { ...base, endpoint: ENDPOINT + '2', slot, at: now - 2 * 86400000 };
  const fs = memoryFs({ 'pushSubs/fresh': fresh, 'pushSubs/old': old });
  const r = await reminders({ fs, send: async () => 404, now });
  assert.equal(r.sent, 0);
  assert.ok(fs.db.has('pushSubs/fresh'), 'a 404 on a new subscription is treated as temporary');
  assert.ok(!fs.db.has('pushSubs/old'), 'a 404 on an old subscription removes it');
  assert.equal(fs.db.get('pushSubs/fresh').last, undefined, 'will retry on the next run');
  const fs2 = memoryFs({ 'pushSubs/a': { ...fresh } });
  await reminders({ fs: fs2, send: async () => 410, now });
  assert.ok(!fs2.db.has('pushSubs/a'), '410 Gone always removes it');
});
