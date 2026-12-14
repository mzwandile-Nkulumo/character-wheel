// Pure game logic: levels, stats, streaks and the privacy-safe share payload.
// No DOM access here, so it runs (and is tested) in Node as well as the browser.
import { DEFAULT_ACTIONS } from './defaults.js';

export const CURVES = {
  overall: { base: 100, step: 25 }, // same as the vault: 100, 125, 150 ...
  category: { base: 20, step: 10 }, // 20, 30, 40 ... per life area
};

export function levelFrom(xp, { base, step }) {
  let level = 1, need = base, rest = Math.max(0, Math.floor(Number(xp) || 0));
  while (rest >= need) { rest -= need; level++; need += step; }
  return { level, into: rest, need, frac: rest / need };
}

export const RANKS = [
  [1, 'Novice'], [3, 'Initiate'], [5, 'Apprentice'], [8, 'Journeyman'], [12, 'Adept'],
  [17, 'Expert'], [23, 'Veteran'], [30, 'Master'], [40, 'Grandmaster'], [50, 'Legend'],
];
export function rankFor(level) {
  let r = RANKS[0][1];
  for (const [l, name] of RANKS) if (level >= l) r = name;
  return r;
}

// Class = archetype of your leading area. Two close leaders make a hybrid;
// an even wheel makes a Polymath.
export function classFor(cats) {
  if (!cats.length || !cats.some((c) => c.xp > 0)) return 'Unawakened';
  const v = cats.map((c) => ({ a: c.archetype || c.name, x: c.value - 1 })).sort((p, q) => q.x - p.x);
  const max = v[0].x, min = v[v.length - 1].x;
  if (cats.length >= 3 && max >= 2 && min >= max * 0.75) return 'Polymath';
  if (v[1] && v[1].x > 0 && v[1].x >= max * 0.85) return `${v[0].a}-${v[1].a}`;
  return v[0].a;
}

// ---------- dates ----------
export const pad2 = (n) => String(n).padStart(2, '0');
export const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export function weekKey(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${pad2(w)}`;
}

// ---------- habits ----------
// date -> number of distinct daily quests done that day
export function dailyCounts(logs, dailyIds) {
  const ids = new Set(dailyIds);
  const by = new Map();
  for (const l of logs) {
    if (!ids.has(l.actionId)) continue;
    if (!by.has(l.date)) by.set(l.date, new Set());
    by.get(l.date).add(l.actionId);
  }
  return new Map([...by].map(([k, s]) => [k, s.size]));
}

// Consecutive days hitting the habit threshold (3, as in the vault). Today counts once reached.
export function streak(logs, dailyIds, now = new Date()) {
  if (!dailyIds.length) return 0;
  const need = Math.min(3, dailyIds.length);
  const counts = dailyCounts(logs, dailyIds);
  const hit = (d) => (counts.get(dateKey(d)) ?? 0) >= need;
  let d = now, s = 0;
  if (!hit(d)) d = addDays(d, -1);
  while (hit(d)) { s++; d = addDays(d, -1); }
  return s;
}

export function latestReview(state) {
  const weeks = Object.keys(state.reviews || {}).sort().reverse();
  return weeks.length ? { week: weeks[0], scores: state.reviews[weeks[0]] } : null;
}

// ---------- the sheet ----------
// ---------- group agreement ----------
// The standard quests (from the vault) are pre-agreed at their default XP.
// Everything else needs a council proposal that the group approves.
export const DEFAULT_XP = Object.fromEntries(DEFAULT_ACTIONS.map((a) => [a.id, a.xp]));

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

// Majority of the whole group, the proposer counting as an implicit yes.
// Voters are the other members when the proposal was made. A voter who left without
// voting stops counting; votes already cast stand. Agreed XP = median of the proposer's
// XP and every approver's suggested XP.
export function decideProposal(p, memberIds) {
  const votes = p.votes || {};
  const eligible = (p.voters || []).filter((u) => u !== p.by && (memberIds.has(u) || votes[u]));
  const n = eligible.length;
  if (!n) return { status: 'pending', waiting: true, yes: 0, no: 0, need: 1, n: 0 };
  const need = Math.floor((n + 1) / 2);
  const yes = eligible.filter((u) => votes[u]?.ok === true);
  const no = eligible.filter((u) => votes[u]?.ok === false);
  const base = { yes: yes.length, no: no.length, need, n };
  if (yes.length >= need) return { ...base, status: 'approved', xp: median([p.xp, ...yes.map((u) => votes[u].xp)]) };
  if (no.length > n - need) return { ...base, status: 'rejected', xp: 0 };
  return { ...base, status: 'pending' };
}

const fromDecision = (pid, state, proposed) => {
  const d = pid && state.decisions?.[pid];
  if (d) return d.status === 'approved' ? { status: 'approved', xp: d.xp } : { status: 'rejected', xp: 0 };
  return { status: pid ? 'pending' : 'unverified', xp: 0, proposed };
};

// status: standard | approved | pending | rejected | unverified
export function questStatus(a, state) {
  if (a.private) return { status: 'private', xp: a.xp };
  if (!a.proposalId && DEFAULT_XP[a.id] === a.xp) return { status: 'standard', xp: a.xp };
  return fromDecision(a.proposalId, state, a.xp);
}

export function logStatus(l, state, actionsById) {
  if (l.private) return { status: 'private', xp: l.xp };
  if (!l.proposalId && DEFAULT_XP[l.actionId] === l.xp) return { status: 'standard', xp: l.xp };
  const pid = l.proposalId || (actionsById ? actionsById.get(l.actionId) : state.actions.find((a) => a.id === l.actionId))?.proposalId;
  return fromDecision(pid, state, l.xp);
}

// Group totals and exported wheels use the same visibility boundary.
export function sharedProgress(state) {
  return { ...state, actions: state.actions.filter((a) => !a.private), logs: state.logs.filter((l) => !l.private) };
}

export function computeSheet(state, now = new Date()) {
  const xpBy = new Map();
  const byId = new Map(state.actions.map((a) => [a.id, a]));
  let total = 0, pendingXP = 0;
  for (const l of state.logs) {
    const v = logStatus(l, state, byId);
    if (v.status === 'pending') pendingXP += l.xp;
    if (!v.xp) continue;
    xpBy.set(l.catId, (xpBy.get(l.catId) || 0) + v.xp);
    total += v.xp;
  }
  const cats = state.categories.map((c) => {
    const xp = xpBy.get(c.id) || 0;
    const L = levelFrom(xp, CURVES.category);
    return { ...c, xp, ...L, value: L.level + L.frac };
  });
  const overall = levelFrom(total, CURVES.overall);
  const dailyIds = state.actions.filter((a) => a.daily).map((a) => a.id);
  return {
    totalXP: total, pendingXP, overall, cats, dailyIds,
    streak: streak(state.logs, dailyIds, now),
    rank: rankFor(overall.level),
    className: classFor(cats),
  };
}

// ---------- colour ----------
export const DEFAULT_ACCENT = '#2f8f83';
export const ACCENT_PRESETS = [
  ['Teal', '#2f8f83'], ['Emerald', '#3fa34d'], ['Ocean', '#3b7dd8'], ['Violet', '#8a5cf6'],
  ['Rose', '#d9467a'], ['Crimson', '#c0392b'], ['Amber', '#d49a1f'], ['Slate', '#6b7d8c'],
];
export const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
// mix two #rrggbb colours: t = 0 -> a, t = 1 -> b
export function mixHex(a, b, t) {
  const A = rgb(a), B = rgb(b);
  return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
// WCAG relative luminance, 0 (black) .. 1 (white)
export function luminance(h) {
  const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// readable text colour on top of an accent fill
export const onAccent = (h) => (luminance(h) > 0.4 ? '#0b0d0e' : '#ffffff');

// Radar scale: at least 5 levels, grows with your best area.
export const niceMax = (v) => Math.max(5, Math.ceil(v));

// ---------- sharing (aggregates only — never logs, notes or quests) ----------
const r2 = (n) => Math.round(n * 100) / 100;

export function buildShare(state, sheet, { includeRatings = false, now = Date.now() } = {}) {
  const p = {
    v: 1,
    id: state.profile.id,
    n: state.profile.name || 'Player',
    m: state.profile.motto || '',
    l: sheet.overall.level,
    f: r2(sheet.overall.frac),
    x: sheet.totalXP,
    s: sheet.streak,
    k: sheet.className,
    r: sheet.rank,
    t: Math.floor(now / 1000),
    c: sheet.cats.map((c) => [c.name, c.color, c.icon || '', r2(c.value)]),
    a: state.settings?.accent || DEFAULT_ACCENT,
  };
  if (includeRatings) {
    const rv = latestReview(state);
    if (rv) {
      p.w = sheet.cats.map((c) => (Number.isFinite(rv.scores[c.id]) ? rv.scores[c.id] : null));
      p.wk = rv.week;
    }
  }
  return sanitizeShare(p);
}

const str = (v, max) => typeof v === 'string'
  ? Array.from(v.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, max).join('').trim() : '';
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const HEX = /^#[0-9a-f]{6}$/i;

// Friend payloads are untrusted input: whitelist every field and clamp every number.
export function sanitizeShare(o) {
  if (!o || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.c)) return null;
  const id = str(o.id, 40);
  if (!/^[\w-]{4,40}$/.test(id)) return null;
  const c = o.c.slice(0, 16).map((e) => Array.isArray(e) ? [
    str(e[0], 24) || '?', HEX.test(e[1]) ? e[1] : '#888888', str(e[2], 2), num(e[3], 0, 500, 1),
  ] : null).filter(Boolean);
  if (c.length < 3) return null;
  const p = {
    v: 1, id, n: str(o.n, 40) || 'Player', m: str(o.m, 80),
    l: Math.round(num(o.l, 1, 999, 1)), f: num(o.f, 0, 1, 0), x: Math.round(num(o.x, 0, 1e8, 0)),
    s: Math.round(num(o.s, 0, 1e5, 0)), k: str(o.k, 50), r: str(o.r, 20), t: num(o.t, 0, 1e11, 0), c,
    a: isHex(o.a) ? o.a.toLowerCase() : DEFAULT_ACCENT, // older links without a colour get the default
  };
  if (Array.isArray(o.w) && o.w.length === c.length) {
    p.w = o.w.map((x) => (x === null ? null : num(x, 0, 10, null)));
    p.wk = /^\d{4}-W\d{2}$/.test(o.wk) ? o.wk : '';
  }
  return p;
}

export function encodeShare(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(code) {
  try {
    let b = String(code).replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const bytes = Uint8Array.from(atob(b), (ch) => ch.charCodeAt(0));
    return sanitizeShare(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

// Accepts a full share link or a bare code.
export function extractCode(text) {
  const s = String(text || '');
  const m = s.match(/[#&?]c=([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  const t = s.trim();
  return /^[A-Za-z0-9_-]{16,}$/.test(t) ? t : null;
}
