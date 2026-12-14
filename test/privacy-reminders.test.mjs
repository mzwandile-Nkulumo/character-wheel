import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSheet, questStatus, sharedProgress } from '../js/engine.js';
import { accountItems, metaOf, unpackAccount } from '../js/merge.js';
import { load, normalize, persist } from '../js/store.js';
import { reminderCalendar, validTime } from '../js/reminders.js';

test('private quests survive backup and account sync without affecting any group progress', () => {
  const state = normalize({});
  const a = { id: 'rehearsal', name: 'Rehearsal', catId: state.categories[0].id, xp: 15, private: true, daily: true };
  state.actions.push(a);
  state.logs.push({ id: 'entry', actionId: a.id, name: a.name, catId: a.catId, xp: a.xp, date: '2026-12-14' });
  const restored = normalize(JSON.parse(JSON.stringify(state)));
  assert.equal(questStatus(a, restored).status, 'private');
  assert.equal(computeSheet(restored).totalXP, 15);
  const shared = sharedProgress(restored);
  assert.deepEqual([shared.logs.length, computeSheet(shared).totalXP, computeSheet(shared).pendingXP], [0, 0, 0]);
  assert(!shared.actions.some((x) => x.id === a.id));
  assert(!metaOf(restored).actions.some((x) => x.id === a.id));
  const { logs, actions } = unpackAccount(accountItems(restored));
  assert.deepEqual(logs, restored.logs);
  assert.deepEqual(actions, [restored.actions.at(-1)]);
});

test('private entries stay outside the legacy browser store across reload and sign-out', (t) => {
  const storage = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const state = normalize({});
  const a = state.actions[0];
  state.logs.push({ id: 'daily', actionId: a.id, name: 'Only my entry', catId: a.catId, xp: a.xp, date: '2026-12-14', private: true });
  assert(persist(state));
  assert(!storage.get('character-wheel.v1').includes('Only my entry'));
  assert.equal(load().logs[0].private, true);
  assert(persist(normalize({})));
  assert.equal(load().logs.length, 0);
  assert(!storage.has('character-wheel.v1.personal'));
});

test('calendar export uses the next local occurrence, stable UID and an on-time daily alarm', () => {
  const now = new Date(2026, 11, 31, 19, 30);
  const later = reminderCalendar('20:05', 'alice', now);
  const earlier = reminderCalendar('08:00', 'alice', now);
  assert.match(later, /DTSTART:20261231T200500\r\n/);
  assert.match(earlier, /DTSTART:20270101T080000\r\n/);
  for (const event of [later, earlier]) {
    assert.match(event, /UID:daily-alice@lifeforge.web.app\r\n/);
    assert.match(event, /RRULE:FREQ=DAILY\r\n/);
    assert.match(event, /BEGIN:VALARM\r\nTRIGGER:PT0M\r\nACTION:DISPLAY/);
  }
  assert.equal(validTime('24:00'), false);
  assert.throws(() => reminderCalendar('09:99', 'alice', now));
});
