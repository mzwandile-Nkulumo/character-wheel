// Pure helpers for syncing one person's data across their devices.
import { normalize } from './store.js';

// Everything except the entries (synced one document per entry) and device-only account info.
export const metaOf = (st) => {
  const { logs, account, ...m } = st; // eslint-disable-line no-unused-vars
  return { ...m, actions: m.actions.filter((a) => !a.private) };
};

// Private quests sync independently of legacy metadata. The prefix cannot occur in generated IDs.
export const PRIVATE_QUEST = '~quest.';
export const accountItems = (st) => [
  ...st.logs, ...st.actions.filter((a) => a.private).map((a) => ({ ...a, id: PRIVATE_QUEST + a.id })),
];
export function unpackAccount(items) {
  const actions = [], logs = [];
  for (const item of items) {
    if (item.private && item.id.startsWith(PRIVATE_QUEST)) actions.push({ ...item, id: item.id.slice(PRIVATE_QUEST.length) });
    else logs.push(item);
  }
  return { actions, logs };
}

// FNV-1a: cheap change detection, not security.
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + '.' + str.length.toString(36);
}

const union = (first, second) => {
  const m = new Map((first || []).map((x) => [x.id, x]));
  for (const x of second || []) if (x && !m.has(x.id)) m.set(x.id, x);
  return [...m.values()];
};

// Signing in on a device that already has entries: the account wins on conflicts,
// anything only this device has is kept. Group = the account's group.
export function mergeStates(local, remoteMeta, remoteLogs) {
  const r = remoteMeta && typeof remoteMeta === 'object' ? remoteMeta : {};
  const rp = r.profile || {};
  const rc = Array.isArray(r.categories) && r.categories.length >= 3 ? r.categories : [];
  return normalize({
    ...local, ...r,
    profile: { ...local.profile, ...rp, name: rp.name || local.profile.name, onboarded: !!(rp.onboarded || local.profile.onboarded) },
    categories: union(rc, local.categories),
    actions: union(r.actions, local.actions),
    logs: union(remoteLogs, local.logs),
    reviews: { ...local.reviews, ...(r.reviews || {}) },
    decisions: { ...local.decisions, ...(r.decisions || {}) },
    outbox: { ...local.outbox, ...(r.outbox || {}) },
    group: r.group ?? null,
    settings: r.settings || local.settings,
    account: local.account,
  });
}
