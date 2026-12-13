import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
const { normalize } = await import('../js/store.js');
const { metaOf, hash, mergeStates } = await import('../js/merge.js');

const log = (id, catId = 'faith', xp = 1) => ({ id, t: 1, date: '2026-12-01', actionId: 'word', catId, name: 'Word', xp, note: '' });

test('metaOf strips logs and account', () => {
  const s = normalize({ logs: [log('a')], account: { email: 'x@y.z' } });
  const m = metaOf(s);
  assert.equal(m.logs, undefined); assert.equal(m.account, undefined); assert.ok(m.categories.length >= 3);
});

test('hash is stable and change-sensitive', () => {
  assert.equal(hash('abc'), hash('abc'));
  assert.notEqual(hash('abc'), hash('abd'));
});

test('merge: account wins conflicts, device-only data kept, account group used', () => {
  const local = normalize({
    profile: { id: 'local1', name: 'Phone', onboarded: true },
    logs: [log('shared', 'faith', 1), log('phoneonly')],
    categories: [...normalize({}).categories, { id: 'chess', name: 'Chess', color: '#123456' }],
    group: { id: 'oldgroup', secret: 'x'.repeat(20), name: 'Old' },
    account: { email: 'me@x.io' },
  });
  local.logs.push({ ...log('chesslog', 'chess') });
  const remote = metaOf(normalize({ profile: { id: 'acc1', name: 'Me', onboarded: true }, group: { id: 'realgroup', secret: 'y'.repeat(20), name: 'Crew' }, settings: { accent: '#ff0000' } }));
  const m = mergeStates(normalize(local), remote, [log('shared', 'faith', 1), log('laptoponly')]);
  assert.equal(m.profile.name, 'Me');
  assert.equal(m.group.id, 'realgroup');
  assert.equal(m.settings.accent, '#ff0000');
  assert.deepEqual(m.logs.map((l) => l.id).sort(), ['chesslog', 'laptoponly', 'phoneonly', 'shared']);
  assert.ok(m.categories.some((c) => c.id === 'chess'));
  assert.equal(m.account.email, 'me@x.io');
});

test('merge with no account data keeps the device data, no group', () => {
  const local = normalize({ profile: { name: 'Solo', onboarded: true }, logs: [log('a')], group: { id: 'g1234', secret: 's'.repeat(20) } });
  const m = mergeStates(local, null, []);
  assert.equal(m.profile.name, 'Solo'); assert.equal(m.logs.length, 1); assert.equal(m.group, null);
});
