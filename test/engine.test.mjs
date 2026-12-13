// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  levelFrom, CURVES, computeSheet, streak, weekKey, dateKey, addDays, classFor,
  buildShare, encodeShare, decodeShare, extractCode, sanitizeShare, rankFor,
} from '../js/engine.js';
import { normalize } from '../js/store.js';

const log = (actionId, catId, xp, date) => ({ id: Math.random().toString(36), t: 0, date, actionId, catId, name: actionId, xp, note: 'secret note' });

test('overall curve matches the vault (100, 125, 150 ...)', () => {
  assert.deepEqual(levelFrom(0, CURVES.overall), { level: 1, into: 0, need: 100, frac: 0 });
  assert.equal(levelFrom(99, CURVES.overall).level, 1);
  assert.equal(levelFrom(100, CURVES.overall).level, 2);
  assert.equal(levelFrom(224, CURVES.overall).level, 2);
  const l3 = levelFrom(225, CURVES.overall);
  assert.equal(l3.level, 3); assert.equal(l3.need, 150); assert.equal(l3.into, 0);
});

test('category curve 20, 30, 40', () => {
  assert.equal(levelFrom(19, CURVES.category).level, 1);
  assert.equal(levelFrom(20, CURVES.category).level, 2);
  assert.equal(levelFrom(50, CURVES.category).level, 3);
});

test('ranks', () => {
  assert.equal(rankFor(1), 'Novice'); assert.equal(rankFor(4), 'Initiate'); assert.equal(rankFor(50), 'Legend');
});

test('streak needs 3 daily habits per day, today optional', () => {
  const now = new Date(2026, 11, 13);
  const d = (n) => dateKey(addDays(now, -n));
  const ids = ['word', 'study', 'exercise', 'journal'];
  const logs = [];
  for (const n of [1, 2, 3]) for (const id of ['word', 'study', 'exercise']) logs.push(log(id, 'x', 1, d(n)));
  logs.push(log('word', 'x', 1, d(0)));          // today only 1 so far: streak still counts yesterday back
  logs.push(log('word', 'x', 1, d(4)), log('word', 'x', 1, d(4)), log('word', 'x', 1, d(4))); // same habit 3x != 3 habits
  assert.equal(streak(logs, ids, now), 3);
  for (const id of ['study', 'exercise']) logs.push(log(id, 'x', 1, d(0)));
  assert.equal(streak(logs, ids, now), 4);
  assert.equal(streak(logs, [], now), 0);
});

test('ISO week keys', () => {
  assert.equal(weekKey(new Date(2026, 11, 13)), '2026-W50');
  assert.equal(weekKey(new Date(2021, 0, 1)), '2020-W53');
});

test('computeSheet + class', () => {
  const s = normalize({});
  s.logs = [log('devtask', 'building', 5, '2026-12-01'), log('shipped', 'building', 30, '2026-12-01'), log('word', 'faith', 1, '2026-12-01')];
  const S = computeSheet(s, new Date(2026, 11, 13));
  assert.equal(S.totalXP, 36);
  const b = S.cats.find((c) => c.id === 'building');
  assert.equal(b.level, 2); assert.equal(b.xp, 35);
  assert.equal(S.className, 'Artificer');
  assert.equal(classFor(S.cats.map((c) => ({ ...c, xp: 0 }))), 'Unawakened');
});

test('share payload contains aggregates only — no logs, notes or quest names', () => {
  const s = normalize({ profile: { name: 'Mzwandile', motto: 'Dare to succeed' } });
  s.logs = [log('assignment', 'studies', 10, '2026-12-01')];
  s.reviews = { '2026-W50': { faith: 7 } };
  const p = buildShare(s, computeSheet(s), { includeRatings: false, now: 1_800_000_000_000 });
  const json = JSON.stringify(p);
  assert.ok(!json.includes('secret note'));
  assert.ok(!json.includes('assignment'));
  assert.equal(p.w, undefined);
  assert.equal(p.c.length, 8);
  const withR = buildShare(s, computeSheet(s), { includeRatings: true });
  assert.equal(withR.w[0], 7); assert.equal(withR.wk, '2026-W50');
});

test('encode/decode round trip with unicode, and link extraction', () => {
  const s = normalize({ profile: { name: 'Zoë ✝ 王' } });
  const p = buildShare(s, computeSheet(s));
  const code = encodeShare(p);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeShare(code), p);
  assert.equal(extractCode(`https://x.github.io/character-wheel/#c=${code}`), code);
  assert.equal(extractCode(code), code);
  assert.equal(extractCode('hello'), null);
  assert.equal(decodeShare('not-valid!!'), null);
});

test('sanitizeShare rejects or clamps hostile input', () => {
  assert.equal(sanitizeShare(null), null);
  assert.equal(sanitizeShare({ v: 1, id: 'abcd', c: [['a', '#fff', '', 1]] }), null); // < 3 axes
  const p = sanitizeShare({
    v: 1, id: 'abcd-1234', n: '<img src=x onerror=alert(1)>'.repeat(5), l: 1e9, x: -5,
    c: [['A', 'red;background:url(x)', 'xyz', 9999], ['B', '#00ff00', '', 2], ['C', '#0000ff', '', 'NaN']],
  });
  assert.equal(p.n.length, 40);
  assert.equal(p.l, 999); assert.equal(p.x, 0);
  assert.equal(p.c[0][1], '#888888'); assert.equal(p.c[0][2], 'xy'); assert.equal(p.c[0][3], 500);
  assert.equal(p.c[2][3], 1);
});

test('normalize repairs garbage and keeps valid data', () => {
  const s = normalize({ categories: [{ id: 'a', name: 'A', color: 'nope' }], logs: 'x', settings: { theme: 'neon' } });
  assert.equal(s.categories.length, 8); // too few categories -> defaults
  assert.equal(s.settings.theme, 'dark');
  assert.ok(s.actions.length > 20);
  const round = normalize(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(round, s);
});

test('accent colour: stored, shared, sanitized, readable', async () => {
  const { mixHex, onAccent, DEFAULT_ACCENT } = await import('../js/engine.js');
  const s = normalize({ settings: { accent: '#D9467A' } });
  assert.equal(s.settings.accent, '#d9467a');
  assert.equal(normalize({ settings: { accent: 'red' } }).settings.accent, DEFAULT_ACCENT);
  const p = buildShare(s, computeSheet(s));
  assert.equal(p.a, '#d9467a');
  assert.equal(decodeShare(encodeShare(p)).a, '#d9467a');
  const evil = sanitizeShare({ ...p, a: 'red;background:url(x)' });
  assert.equal(evil.a, DEFAULT_ACCENT);
  const old = { ...p }; delete old.a;           // links made before v1.1 still work
  assert.equal(sanitizeShare(old).a, DEFAULT_ACCENT);
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(onAccent('#2f8f83'), '#ffffff');
  assert.equal(onAccent('#f1e05a'), '#0b0d0e');
});
