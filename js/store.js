// Local-only persistence. Everything you log lives in this browser's storage.
import { validTime } from './reminders.js';
import { DEFAULT_CATEGORIES, DEFAULT_ACTIONS } from './defaults.js';

const KEY = 'character-wheel.v1';
const HEX = /^#[0-9a-f]{6}$/i;

export const uid = () => (globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`).replace(/[^\w-]/g, '');

const pid = (v) => typeof v === 'string' && /^[\w-]{1,60}$/.test(v);
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const s = (v, max) => String(v ?? '').slice(0, max);

// Repairs any shape (old version, partial import) into a valid state.
export function normalize(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const p = r.profile || {};
  const profile = {
    id: typeof p.id === 'string' && /^[\w-]{4,40}$/.test(p.id) ? p.id : uid(),
    name: s(p.name, 40), motto: s(p.motto, 80),
    avatar: typeof p.avatar === 'string' && p.avatar.startsWith('data:image/') ? p.avatar : null,
    onboarded: !!p.onboarded, created: p.created || Date.now(),
  };
  const hasCats = Array.isArray(r.categories) && r.categories.length >= 3;
  const categories = (hasCats ? r.categories : DEFAULT_CATEGORIES).map((c) => ({
    id: s(c.id, 60) || uid(), name: s(c.name, 24) || 'Area', color: HEX.test(c.color) ? c.color : '#888888',
    archetype: s(c.archetype, 20), icon: Array.from(String(c.icon ?? '')).slice(0, 2).join(''),
  }));
  const catIds = new Set(categories.map((c) => c.id));
  const actions = (Array.isArray(r.actions) ? r.actions : hasCats ? [] : DEFAULT_ACTIONS)
    .filter((a) => catIds.has(a.catId))
    .map((a) => ({ id: s(a.id, 60) || uid(), catId: a.catId, name: s(a.name, 40) || 'Quest', xp: clampInt(a.xp, 1, 100, 1), daily: !!a.daily,
      ...(a.private === true ? { private: true } : pid(a.proposalId) ? { proposalId: a.proposalId } : {}) }));
  const privateIds = new Set(actions.filter((a) => a.private).map((a) => a.id));
  const logs = (Array.isArray(r.logs) ? r.logs : [])
    .filter((l) => l && catIds.has(l.catId) && /^\d{4}-\d{2}-\d{2}$/.test(l.date))
    .map((l) => ({ id: s(l.id, 60) || uid(), t: Number(l.t) || 0, date: l.date, actionId: s(l.actionId, 60), catId: l.catId,
      name: s(l.name, 40), xp: clampInt(l.xp, 1, 100, 1), note: s(l.note, 280), ...(l.private === true || privateIds.has(l.actionId) ? { private: true } : pid(l.proposalId) ? { proposalId: l.proposalId } : {}) }))
    .sort((a, b) => a.t - b.t);
  const reviews = {};
  for (const [wk, sc] of Object.entries(r.reviews || {})) {
    if (!/^\d{4}-W\d{2}$/.test(wk) || !sc || typeof sc !== 'object') continue;
    reviews[wk] = {};
    for (const [id, v] of Object.entries(sc)) if (catIds.has(id)) reviews[wk][id] = clampInt(v, 1, 10, 5);
  }
  // group membership (one group at a time) + council state
  const gr = r.group;
  const group = gr && typeof gr.id === 'string' && /^[\w-]{4,60}$/.test(gr.id) && typeof gr.secret === 'string'
    ? { id: gr.id, secret: s(gr.secret, 80), name: s(gr.name, 40) || 'Group' } : null;
  const decisions = {};
  for (const [k, d] of Object.entries(r.decisions || {})) {
    if (pid(k) && d && ['approved', 'rejected'].includes(d.status)) decisions[k] = { status: d.status, xp: d.status === 'approved' ? clampInt(d.xp, 1, 100, 1) : 0 };
  }
  // my proposals not yet accepted by the server (offline, or not in a group yet)
  const outbox = {};
  for (const [k, p] of Object.entries(r.outbox || {})) {
    if (pid(k) && p && catIds.has(p.catId)) outbox[k] = { kind: p.kind === 'once' ? 'once' : 'quest', catId: p.catId, name: s(p.name, 40) || 'Quest', xp: clampInt(p.xp, 1, 100, 1), daily: !!p.daily, createdAt: Number(p.createdAt) || Date.now() };
  }
  const st = r.settings || {};
  return {
    version: 2, profile, categories, actions, logs, reviews, group, decisions, outbox,
    account: r.account && typeof r.account.email === 'string' ? { email: s(r.account.email, 120) } : null,
    settings: {
      tutorial: ['intro', 'quest', 'sheet', 'done', 'skipped', 'available'].includes(st.tutorial) ? st.tutorial : (profile.onboarded ? 'available' : 'intro'),
      tutorialAction: pid(st.tutorialAction) ? st.tutorialAction : '',
      tutorialResult: st.tutorialResult === 'saved' ? 'saved' : 'preview',
      tutorialLogged: st.tutorialLogged === true,
      reminderChoice: st.reminderChoice === 'skip' || validTime(st.reminderChoice) ? st.reminderChoice : '',
      theme: ['auto', 'dark', 'light'].includes(st.theme) ? st.theme : 'dark',
      accent: HEX.test(st.accent) ? st.accent.toLowerCase() : '#2f8f83',
      shareRatings: !!st.shareRatings,
    },
  };
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      const personal = JSON.parse(localStorage.getItem(KEY + '.personal') || 'null');
      if (personal && personal.profile === saved.profile?.id && personal.email === (saved.account?.email || '')) {
        saved.actions = [...(saved.actions || []), ...personal.actions];
        saved.logs = [...(saved.logs || []), ...personal.logs];
      }
      return normalize(saved);
    }
  } catch { /* corrupt or blocked storage: start fresh */ }
  return normalize({});
}

export function persist(state) {
  try {
    // Older installed clients read KEY and do not understand the privacy flag.
    const actions = state.actions.filter((a) => a.private), logs = state.logs.filter((l) => l.private);
    if (actions.length || logs.length) {
      localStorage.setItem(KEY + '.personal', JSON.stringify({ profile: state.profile.id, email: state.account?.email || '', actions, logs }));
    } else localStorage.removeItem(KEY + '.personal');
    localStorage.setItem(KEY, JSON.stringify({ ...state, actions: state.actions.filter((a) => !a.private), logs: state.logs.filter((l) => !l.private) }));
    return true;
  } catch { return false; }
}
