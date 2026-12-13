// Group agreement rules. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideProposal, questStatus, logStatus, computeSheet, median } from '../js/engine.js';
import { normalize } from '../js/store.js';

const prop = (voters, votes = {}, xp = 8) => ({ id: 'p1', by: 'A', xp, voters, votes });
const members = (...ids) => new Set(['A', ...ids]);

test('median', () => {
  assert.equal(median([8]), 8);
  assert.equal(median([8, 6]), 7);
  assert.equal(median([1, 9, 5]), 5);
  assert.equal(median([2, 3, 4, 10]), 4); // 3.5 rounds to 4
});

test('alone in a group: waits for members, never self-approves', () => {
  const d = decideProposal(prop([]), members());
  assert.equal(d.status, 'pending');
  assert.equal(d.waiting, true);
});

test('group of 2: the other member decides', () => {
  assert.equal(decideProposal(prop(['B']), members('B')).status, 'pending');
  const yes = decideProposal(prop(['B'], { B: { ok: true, xp: 6 } }), members('B'));
  assert.deepEqual([yes.status, yes.xp], ['approved', 7]); // median(8 proposed, 6)
  assert.equal(decideProposal(prop(['B'], { B: { ok: false, xp: 6 } }), members('B')).status, 'rejected');
});

test('group of 3: proposer + 1 yes is a majority; 2 no rejects', () => {
  const m = members('B', 'C');
  assert.equal(decideProposal(prop(['B', 'C'], { B: { ok: true, xp: 10 } }), m).status, 'approved');
  assert.equal(decideProposal(prop(['B', 'C'], { B: { ok: false, xp: 1 } }), m).status, 'pending');
  assert.equal(decideProposal(prop(['B', 'C'], { B: { ok: false, xp: 1 }, C: { ok: false, xp: 1 } }), m).status, 'rejected');
});

test('group of 5: needs 2 others; XP is median of proposer + approvers', () => {
  const m = members('B', 'C', 'D', 'E');
  const v = ['B', 'C', 'D', 'E'];
  assert.equal(decideProposal(prop(v, { B: { ok: true, xp: 4 } }), m).status, 'pending');
  const d = decideProposal(prop(v, { B: { ok: true, xp: 4 }, C: { ok: true, xp: 20 } }), m);
  assert.deepEqual([d.status, d.xp, d.yes, d.need], ['approved', 8, 2, 2]);
  assert.equal(decideProposal(prop(v, { B: { ok: false, xp: 1 }, C: { ok: false, xp: 1 } }), m).status, 'pending');
  assert.equal(decideProposal(prop(v, { B: { ok: false, xp: 1 }, C: { ok: false, xp: 1 }, D: { ok: false, xp: 1 } }), m).status, 'rejected');
});

test('members who left without voting stop blocking; their cast votes still count', () => {
  // B left without voting, C approved -> only C eligible -> approved
  assert.equal(decideProposal(prop(['B', 'C'], { C: { ok: true, xp: 8 } }), members('C')).status, 'approved');
  // B voted yes then left -> still counts
  assert.equal(decideProposal(prop(['B'], { B: { ok: true, xp: 8 } }), members()).status, 'approved');
});

test('proposer vote and non-voter votes are ignored', () => {
  const d = decideProposal(prop(['B'], { A: { ok: true, xp: 99 }, Z: { ok: true, xp: 99 } }), members('B', 'Z'));
  assert.equal(d.status, 'pending');
});

test('quest + log status: standard quests count, custom quests only once approved', () => {
  const s = normalize({});
  s.actions.push({ id: 'bike', catId: 'health', name: 'Fixed my bike', xp: 8, daily: false, proposalId: 'p1' });
  s.actions.push({ id: 'word', catId: 'faith', name: 'Read the Word', xp: 1, daily: true });
  assert.equal(questStatus(s.actions.find((a) => a.id === 'word' && a.xp === 1), s).status, 'standard');
  const bike = s.actions.find((a) => a.id === 'bike');
  assert.equal(questStatus(bike, s).status, 'pending');

  s.logs = [
    { id: 'l1', t: 1, date: '2026-12-01', actionId: 'word', catId: 'faith', name: 'Read the Word', xp: 1, note: '' },
    { id: 'l2', t: 2, date: '2026-12-01', actionId: 'bike', catId: 'health', name: 'Fixed my bike', xp: 8, note: '' },
    { id: 'l3', t: 3, date: '2026-12-01', actionId: 'custom', catId: 'rest', name: 'Nap', xp: 50, note: '', proposalId: 'p2' },
    { id: 'l4', t: 4, date: '2026-12-01', actionId: 'devtask', catId: 'building', name: 'Dev task done', xp: 99, note: '' }, // tampered XP
  ];
  let S = computeSheet(s);
  assert.equal(S.totalXP, 1);                 // only the standard quest counts
  assert.equal(S.pendingXP, 8 + 50);
  assert.equal(logStatus(s.logs[3], s).status, 'unverified');

  s.decisions = { p1: { status: 'approved', xp: 7 }, p2: { status: 'rejected', xp: 0 } };
  S = computeSheet(s);
  assert.equal(S.totalXP, 1 + 7);             // agreed XP, not the proposed 8
  assert.equal(S.cats.find((c) => c.id === 'health').xp, 7);
  assert.equal(logStatus(s.logs[2], s).status, 'rejected');
  assert.equal(S.pendingXP, 0);
});
