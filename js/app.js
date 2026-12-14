import { SPARE_COLORS } from './defaults.js';
import { load, persist, normalize, uid } from './store.js';
import {
  computeSheet, sharedProgress, dateKey, weekKey, addDays, dailyCounts, latestReview, niceMax,
  buildShare, sanitizeShare, extractCode, rankFor,
  ACCENT_PRESETS, DEFAULT_ACCENT, onAccent, mixHex, isHex,
  DEFAULT_XP, decideProposal, questStatus, logStatus,
} from './engine.js';
import { wheelSVG, esc } from './wheel.js';
import { cardPNG } from './card.js';
import * as sync from './sync.js';
import { validTime, roundTime, googleCalendarUrl, calendarFilePath } from './reminders.js';
import { metaOf, hash, mergeStates, accountItems, unpackAccount, PRIVATE_QUEST } from './merge.js';
import { icon } from './icons.js';
import * as push from './push.js';

const VERSION = '2.8.0';
const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const dialog = $('#modal');
const modalBody = $('#modal-body');

let state = load();
let tab = 'sheet';
let showRatings = true;
let logFilter = 'all';
let logLimit = 40;
let modalRefresh = null;
let installEvt = null;
let updateAccepted = false;
let pendingInvite = null;

// Live group data (Firestore keeps its own offline cache, so this is rebuilt on start).
const remote = { members: [], proposals: [], logs: [], activity: [], membersLoaded: false, status: 'off' };
let groupGeneration = 0;
let unwatch = null, pubTimer = null, flushing = false, kickedOut = false;

// ---------- small helpers ----------
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const bar = (frac, color) =>
  `<div class="bar"><i style="width:${(Math.min(1, Math.max(0, frac)) * 100).toFixed(1)}%${color ? `;background:${color}` : ''}"></i></div>`;
const dot = (c, cls = '') => `<span class="dot ${cls}" style="--c:${c.color}">${esc(c.icon || '')}</span>`;
const fmtDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); };
const ago = (sec) => { const d = Math.floor((Date.now() / 1000 - sec) / 86400); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
const agoMs = (ms) => { const m = Math.floor((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`; };
const catOf = (id) => state.categories.find((c) => c.id === id);
const sheet = () => computeSheet(state);
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* unsupported */ } };
const myUid = () => sync.uidNow();
const memberIds = () => new Set(remote.members.map((m) => m.id));

// status pill: standard quests need none
const PILL = {
  private: '<span class="pill">Only me</span>',
  approved: '<span class="pill ok" title="Agreed by your group">✓ agreed</span>',
  pending: '<span class="pill wait" title="Waiting for your group to vote">vote</span>',
  unverified: '<span class="pill wait" title="Needs a group to approve it">vote</span>',
  rejected: '<span class="pill no" title="Your group rejected this">void</span>',
};
const pill = (st) => PILL[st] || '';

function save() { const ok = persist(state); scheduleAccountPush(); return ok; }

function commit() {
  if (!save()) toast('Storage is full or blocked. Export a backup from Me → Data.');
  render();
  schedulePublish();
}


// ---------- account (sync between my own devices) ----------
// users/{uid} holds everything but the entries; users/{uid}/logs holds one doc per entry
// (notes included: this is the owner's private space, never the group's).
// The "book" remembers what this device last sent/received, so only changes travel.
const SYNC_KEY = 'character-wheel.sync.v25';
const acct = { status: 'off', unwatch: null, timer: null, stale: false, orphans: {}, book: null };
try {
  const current = localStorage.getItem(SYNC_KEY);
  const b = JSON.parse(current || localStorage.getItem('character-wheel.sync'));
  if (b?.uid && b.logs) {
    if (!current) {
      // A legacy device may have recorded private items as deletions. Read those records afresh.
      b.lastSu = 0;
      for (const [id, entry] of Object.entries(b.logs)) if (entry[0] === null) delete b.logs[id];
    }
    acct.book = b;
  }
} catch { /* none yet */ }
const saveBook = () => { try { localStorage.setItem(SYNC_KEY, JSON.stringify(acct.book)); } catch { /* storage full */ } };
const newBook = (u) => ({ uid: u, lastSu: 0, metaAt: 0, metaH: '', logs: {} });
const syncing = () => !!(state.account && acct.book && !acct.stale);

function scheduleAccountPush(ms = 1200) {
  if (!syncing()) return;
  clearTimeout(acct.timer);
  acct.timer = setTimeout(pushAccount, ms);
}

function pushAccount() {
  if (!syncing()) return;
  const b = acct.book, at = Date.now();
  const m = JSON.stringify(metaOf(state)), mh = hash(m);
  if (mh !== b.metaH) { sync.pushMeta(b.uid, m, at); b.metaH = mh; b.metaAt = at; }
  const ups = [], seen = new Set();
  for (const l of accountItems(state)) {
    seen.add(l.id);
    const h = hash(JSON.stringify(l));
    if (b.logs[l.id]?.[0] !== h) { ups.push(l); b.logs[l.id] = [h, at]; }
  }
  // only tombstone entries this device actually had (a hash), not ones still waiting for their area
  const dels = Object.keys(b.logs).filter((id) => !seen.has(id) && b.logs[id][0] && !acct.orphans[id]);
  for (const id of dels) b.logs[id] = [null, at];
  if (ups.length || dels.length) sync.pushLogs(b.uid, ups, dels, at);
  saveBook();
}

function rehash(ids) {
  for (const l of accountItems(state)) if (ids.has(l.id) && acct.book.logs[l.id]) acct.book.logs[l.id][0] = hash(JSON.stringify(l));
}

function applyRemoteMeta(d) {
  const b = acct.book;
  if (!b || !(d.at > b.metaAt) || typeof d.m !== 'string') return;
  let m;
  try { m = JSON.parse(d.m); } catch { return; }
  const prevGroup = state.group?.id;
  const orphanIds = new Set(Object.keys(acct.orphans));
  const recovered = unpackAccount(Object.values(acct.orphans));
  state = normalize({ ...m, actions: [...(m.actions || []), ...state.actions.filter((a) => a.private), ...recovered.actions],
    logs: [...state.logs, ...recovered.logs], account: state.account });
  for (const l of accountItems(state)) delete acct.orphans[l.id];
  rehash(orphanIds);
  b.metaAt = d.at;
  b.metaH = hash(JSON.stringify(metaOf(state)));
  persist(state); saveBook();
  if (state.group?.id !== prevGroup) { stopGroup(); if (state.group) startGroup(); }
  schedulePublish();
  refresh();
}

function applyRemoteLogs(changes) {
  const b = acct.book;
  if (!b) return;
  const touched = new Set();
  let removed = false;
  for (const c of changes) {
    b.lastSu = Math.max(b.lastSu, c.suMs || 0);
    if (c.at <= (b.logs[c.id]?.[1] ?? -1)) continue; // my own write coming back, or older than what I have
    const isQuest = c.id.startsWith(PRIVATE_QUEST);
    const items = isQuest ? state.actions : state.logs;
    const id = isQuest ? c.id.slice(PRIVATE_QUEST.length) : c.id;
    const i = items.findIndex((l) => l.id === id);
    if (c.del) {
      if (i >= 0) { items.splice(i, 1); removed = true; }
      delete acct.orphans[c.id];
      b.logs[c.id] = [null, c.at];
    } else {
      let l;
      try { l = JSON.parse(c.d); } catch { continue; }
      l.id = id;
      if (i >= 0) items[i] = l; else items.push(l);
      b.logs[c.id] = ['', c.at];
      touched.add(c.id);
    }
  }
  if (touched.size || removed) {
    const want = accountItems(state).filter((l) => touched.has(l.id));
    state = normalize(state);
    const kept = new Set(accountItems(state).map((l) => l.id));
    for (const l of want) if (!kept.has(l.id)) acct.orphans[l.id] = l; // its area hasn't arrived yet
    rehash(touched);
    persist(state);
    schedulePublish();
    refresh();
  }
  saveBook();
}

function stopAccount() {
  acct.unwatch?.();
  acct.unwatch = null;
  clearTimeout(acct.timer);
  acct.status = 'off';
}

async function startAccount() {
  if (!state.account || !sync.configured()) return;
  stopAccount();
  acct.status = 'connecting';
  try {
    const u = await sync.authUser();
    if (!u || u.anon || u.email?.toLowerCase() !== state.account.email.toLowerCase()) {
      acct.stale = true; acct.status = 'off'; stopGroup(); refresh(); return;
    }
    acct.stale = false;
    if (acct.book?.uid !== u.uid) { acct.book = newBook(u.uid); saveBook(); }
    acct.unwatch = await sync.watchAccount(u.uid, acct.book.lastSu, {
      onMeta: (d) => { acct.status = 'live'; applyRemoteMeta(d); refresh(); },
      onLogs: applyRemoteLogs,
      onError: (e) => { acct.status = 'offline'; console.warn('[account]', e.code || e.message); refresh(); },
    });
    acct.status = 'live';
    scheduleAccountPush(0);
  } catch (e) {
    acct.status = 'offline';
    console.warn('[account]', e.message);
  }
  refresh();
}

const ACCOUNT_ERRORS = {
  'auth/email-already-in-use': 'That email already has an account. Use Sign in instead.',
  'auth/credential-already-in-use': 'That email already has an account. Use Sign in instead.',
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/invalid-login-credentials': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-not-found': 'Wrong email or password.',
  'auth/invalid-email': "That email address doesn't look right.",
  'auth/missing-password': 'Type your password.',
  'auth/weak-password': 'Use a password of at least 6 characters.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/network-request-failed': "Couldn't reach the account server. Check your connection.",
  'auth/operation-not-allowed': "Email accounts aren't switched on for this app yet (Firebase → Authentication → Email/Password).",
  'not-configured': "This copy of the app isn't connected to a server.",
  timeout: "Couldn't reach the account server. Check your connection.",
};
const accountError = (e) => ACCOUNT_ERRORS[e.code || e.message] || `Something went wrong (${e.code || e.message}).`;

function openAccount(mode = 'create', email = state.account?.email || '') {
  const signin = mode === 'signin';
  const n = state.logs.length;
  const choice = signin && n ? `<fieldset class="choice"><legend class="small">This device already has ${n} entr${n === 1 ? 'y' : 'ies'}</legend>
      <label class="row gap"><input type="radio" name="mode" value="merge" checked> Add them to my account</label>
      <label class="row gap"><input type="radio" name="mode" value="replace"> Discard them and use my account's data</label></fieldset>` : '';
  const needsName = !signin && !state.profile.onboarded;
  openModal(`<form id="acct" class="form auth-form">
    <div class="auth-brand"><img src="icons/icon.svg" alt="" width="32" height="32">LifeForge</div>
    <h2>${signin ? 'Sign in' : 'Create your account'}</h2>
    <p class="muted small">${signin ? 'Pick up where you left off.' : 'Keep your character in sync across devices.'}</p>
    ${needsName ? '<label>Character name<input name="pname" autocomplete="nickname" maxlength="40" required></label>' : ''}
    <label>Email<input name="email" type="email" required maxlength="120" autocomplete="email" autocapitalize="none" value="${esc(email)}"></label>
    <label>Password<input name="pw" type="password" required minlength="6" autocomplete="${signin ? 'current-password' : 'new-password'}"></label>
    ${signin ? '<button type="button" class="auth-link" data-act="pw-reset">Forgot password?</button>' : ''}
    ${choice}
    <p class="err small" role="alert" hidden></p>
    <button class="btn primary wide">${signin ? 'Sign in' : 'Create account'}</button>
    <button type="button" class="btn ghost wide" data-act="account" data-mode="${signin ? 'create' : 'signin'}">${signin ? 'Create an account' : 'Back to sign in'}</button>
    ${state.profile.onboarded ? '<button type="button" class="auth-link" data-act="close">Cancel</button>' : '<button type="button" class="auth-link" data-act="guest">Continue as guest</button>'}
  </form>`);
  const f = $('#acct');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const err = f.querySelector('.err'), btn = f.querySelector('.btn.primary');
    const em = f.elements.namedItem('email').value.trim(), pw = f.elements.namedItem('pw').value;
    const how = f.querySelector('input[name="mode"]:checked')?.value || 'replace';
    err.hidden = true; btn.disabled = true; btn.textContent = signin ? 'Signing in…' : 'Creating…';
    try {
      if (signin) await signInAccount(em, pw, how); else {
        const name = needsName ? f.elements.pname.value.trim() : undefined;
        if (needsName && !name) { f.elements.pname.focus(); btn.disabled = false; btn.textContent = 'Create account'; return; }
        await createAccount(em, pw, name);
      }
    } catch (x) {
      console.warn('[account]', x.code || x.message);
      err.textContent = accountError(x); err.hidden = false;
      btn.disabled = false; btn.textContent = signin ? 'Sign in' : 'Create account';
    }
  };
}

async function createAccount(email, pw, name) {
  const u = await sync.createAccount(email, pw);
  if (name) { state.profile.name = name; state.profile.onboarded = true; }
  state.account = { email: u.email || email };
  acct.book = newBook(u.uid); acct.stale = false;
  persist(state); saveBook();
  await startAccount();
  pushAccount();
  closeModal(); render();
  toast('Account created.');
  if (!resumeInvite() && name) showTutorial('intro');
}

async function signInAccount(email, pw, how) {
  await sync.verifyCredentials(email, pw); // fail fast, before touching anything on this device
  // This device's anonymous identity is about to be replaced: leave its group as that identity.
  if (state.group && !state.account) await sync.leaveGroup(state.group.id).catch(() => {});
  await push.forget(); // this device's alerts belong to the identity being left
  stopGroup(); stopAccount();
  state.group = null;
  await sync.flushWrites(5000);
  const u = await sync.signIn(email, pw);
  const r = await sync.pullAccount(u.uid);
  let meta = null;
  try { meta = r.meta ? JSON.parse(r.meta) : null; } catch { /* corrupt: treat as empty */ }
  const items = unpackAccount(r.logs);
  if (items.actions.length) meta = { ...meta, actions: [...(meta?.actions || []), ...items.actions] };
  state = how === 'merge' || !meta ? mergeStates(state, meta, items.logs) : normalize({ ...meta, logs: items.logs });
  state.account = { email: u.email || email };
  const b = newBook(u.uid);
  b.lastSu = r.lastSu; b.metaAt = r.metaAt;
  const pulled = new Set(r.logs.map((l) => l.id));
  for (const [id, at] of Object.entries(r.ats)) b.logs[id] = [pulled.has(id) ? '' : null, at];
  acct.book = b; acct.stale = false; acct.orphans = {};
  rehash(pulled);
  persist(state); saveBook();
  await startAccount();
  pushAccount();
  if (state.group) startGroup();
  push.refresh().catch(() => {});
  closeModal(); tab = 'sheet'; render();
  if (!state.profile.onboarded) guestCharacter();
  else resumeInvite();
  toast(`Signed in. Welcome back${state.profile.name ? `, ${state.profile.name}` : ''}.`);
}

async function signOutAccount(ask = true) {
  if (ask && !confirm('Sign out on this device? Your account keeps everything. This device starts fresh.')) return false;
  pushAccount();
  if (!(await sync.flushWrites(8000)) && !confirm("Some changes haven't reached your account yet (you look offline). Sign out anyway and lose them?")) return false;
  stopAccount(); stopGroup();
  await push.disable().catch(() => {});
  await sync.signOutAccount().catch((e) => console.warn('[account]', e.message));
  try { localStorage.removeItem(SYNC_KEY); localStorage.removeItem('character-wheel.sync'); } catch { /* blocked */ }
  acct.book = null;
  state = normalize({});
  persist(state);
  location.reload();
  return true;
}

function forgotPassword() {
  const email = $('#acct')?.elements.email.value.trim() || '';
  openModal(`<form id="reset-password" class="form auth-form">
    <div class="auth-brand"><img src="icons/icon.svg" alt="" width="32" height="32">LifeForge</div>
    <h2>Reset your password</h2>
    <p class="muted small">Enter your account email to request a reset link.</p>
    <label>Email<input type="email" name="email" value="${esc(email)}" autocomplete="email" autocapitalize="none" maxlength="120" required></label>
    <p class="small" role="status" hidden></p>
    <button class="btn primary wide">Send reset link</button>
    <button type="button" class="auth-link" data-act="account" data-mode="signin">Back to sign in</button>
  </form>`);
  const form = $('#reset-password');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('.primary'), status = form.querySelector('[role=status]');
    button.disabled = true;
    status.hidden = false; status.textContent = 'Sending…';
    try {
      await sync.resetPassword(form.elements.email.value.trim());
    } catch (error) {
      if (error.code !== 'auth/user-not-found') {
        status.textContent = accountError(error); button.disabled = false; return;
      }
    }
    form.elements.email.readOnly = true;
    button.hidden = true;
    status.textContent = 'If this email has an account, check your inbox and spam folder for a reset link.';
  };
}

function accountCard() {
  if (!sync.configured()) return '';
  const a = state.account;
  if (a && !acct.stale) {
    const st = { live: '<span class="pill ok">synced</span>', connecting: '<span class="pill wait">connecting</span>', offline: '<span class="pill wait">offline, will sync</span>' }[acct.status] || '';
    return `<section class="card" id="account-card"><div class="row between"><h2>Account</h2>${st}</div>
      <p class="small">Signed in as <b class="acct-email">${esc(a.email)}</b></p>
      <p class="muted small">Your character, quests, check-ins and private notes sync to every device signed in to this account. Your group sees a wheel calculated from shared entries. Notes and Only me entries stay private.</p>
      <button class="btn ghost" data-act="sign-out">Sign out on this device</button></section>`;
  }
  if (a) {
    return `<section class="card" id="account-card"><h2>Account</h2>
      <p class="muted small">You were signed out of <b>${esc(a.email)}</b>. Sign in again to keep syncing.</p>
      <button class="btn primary" data-act="account" data-mode="signin">Sign in</button></section>`;
  }
  return `<section class="card" id="account-card"><h2>Account</h2>
    <p class="muted small">Using more than one device? Create an account to sync your progress between them. Without one, everything stays in this browser only.</p>
    <div class="row gap wrap"><button class="btn primary" data-act="account" data-mode="create">Create account</button>
    <button class="btn ghost" data-act="account" data-mode="signin">Sign in</button></div></section>`;
}

// ---------- toast ----------
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="link" id="toast-act">${esc(action.label)}</button>` : ''}`;
  el.classList.add('show');
  if (action) $('#toast-act').onclick = () => { el.classList.remove('show'); action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 3000);
}

// ---------- modal ----------
function openModal(html, { refresh = null } = {}) {
  modalRefresh = refresh;
  modalBody.innerHTML = html;
  const title = modalBody.querySelector('h2');
  if (title) { title.id = 'modal-title'; dialog.setAttribute('aria-labelledby', title.id); }
  else dialog.removeAttribute('aria-labelledby');
  if (!dialog.open) dialog.showModal();
}
function closeModal() { modalRefresh = null; if (dialog.open) dialog.close(); }
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeModal(); });
dialog.addEventListener('close', () => { modalRefresh = null; if (!state.profile.onboarded) setTimeout(onboarding, 50); });

// ---------- proposals (any quest that isn't a standard one) ----------
function queueProposal(fields) {
  const pid = uid();
  state.outbox[pid] = { ...fields, createdAt: Date.now() };
  return pid;
}

// Older data: custom quests/entries made before groups existed get proposals now.
function proposeUnverified() {
  let n = 0;
  for (const a of state.actions) {
    if (questStatus(a, state).status === 'unverified') { a.proposalId = queueProposal({ kind: 'quest', catId: a.catId, name: a.name, xp: a.xp, daily: a.daily }); n++; }
  }
  const ids = new Set(state.actions.map((a) => a.id));
  for (const l of state.logs) {
    if (!ids.has(l.actionId) && logStatus(l, state).status === 'unverified') { l.proposalId = queueProposal({ kind: 'once', catId: l.catId, name: l.name, xp: l.xp, daily: false }); n++; }
  }
  return n;
}

async function flushOutbox() {
  if (flushing || !state.group || !remote.membersLoaded || !Object.keys(state.outbox).length) return;
  flushing = true;
  try {
    const me = myUid();
    const voters = [...memberIds()].filter((u) => u !== me);
    for (const [pid, p] of Object.entries(state.outbox)) {
      if (remote.proposals.some((x) => x.id === pid)) { delete state.outbox[pid]; continue; }
      const c = catOf(p.catId);
      try {
        await sync.propose(state.group.id, pid, {
          byName: (state.profile.name || 'Player').slice(0, 40), kind: p.kind, catId: p.catId, catName: (c?.name || 'Area').slice(0, 24),
          name: p.name, xp: p.xp, daily: p.daily, voters, createdAt: p.createdAt,
        });
        delete state.outbox[pid];
        push.nudge();
      } catch (e) {
        if (e.code === 'permission-denied') { delete state.outbox[pid]; console.warn('[council] proposal refused', pid); } else break;
      }
    }
  } finally {
    flushing = false;
    save();
  }
}

// Turn decided votes into local XP, keep voter lists current, celebrate approvals.
function reconcile() {
  const me = myUid();
  if (!me || !remote.membersLoaded || !state.group) return;
  const ids = memberIds();
  const before = sheet();
  let changed = false;
  for (const p of remote.proposals) {
    if (p.by !== me) continue;
    const d = decideProposal(p, ids);
    if (d.status !== 'pending' && !state.decisions[p.id]) {
      state.decisions[p.id] = d.status === 'approved' ? { status: 'approved', xp: d.xp } : { status: 'rejected', xp: 0 };
      changed = true;
      toast(d.status === 'approved' ? `Your group approved “${p.name}” at +${d.xp} XP` : `Your group rejected “${p.name}”`);
    }
    if (d.status === 'pending' && !Object.keys(p.votes || {}).length) {
      const others = [...ids].filter((u) => u !== me).sort();
      if (others.join() !== [...(p.voters || [])].sort().join()) sync.setVoters(state.group.id, p.id, others);
    }
  }
  if (changed) {
    save();
    const after = sheet();
    if (after.overall.level > before.overall.level) levelUp(before, after);
    schedulePublish(0);
  }
}

// ---------- group sync ----------
function memberPayload() {
  const shared = sharedProgress(state);
  const S = computeSheet(shared);
  const r2 = (n) => Math.round(n * 100) / 100;
  return {
    name: (state.profile.name || 'Player').slice(0, 40), motto: (state.profile.motto || '').slice(0, 80), accent: state.settings.accent,
    sheet: { l: S.overall.level, f: r2(S.overall.frac), x: S.totalXP, p: S.pendingXP, s: S.streak, k: S.className, r: S.rank },
    cats: S.cats.map((c) => ({ n: c.name, c: c.color, i: c.icon || '', v: r2(c.value), x: c.xp })),
    quests: shared.actions.slice(0, 200).map((a) => {
      const q = questStatus(a, state);
      return { id: a.id, n: a.name, c: catOf(a.catId)?.name || '', x: q.status === 'approved' ? q.xp : a.xp, d: a.daily, st: q.status };
    }),
  };
}

function schedulePublish(ms = 1500) {
  if (!state.group || !sync.configured() || kickedOut || (state.account && (!syncing() || acct.book.uid !== myUid()))) return;
  clearTimeout(pubTimer);
  pubTimer = setTimeout(() => { if (state.group) sync.publishMember(state.group.id, memberPayload()); }, ms);
}

const remoteLog = (l) => ({ ...l, catName: (catOf(l.catId)?.name || 'Area').slice(0, 24) });

function pushRecentLogs() {
  const since = Date.now() - 30 * 864e5;
  for (const l of state.logs) if (!l.private && l.t >= since) sync.pushLog(state.group.id, remoteLog(l));
}

function stopGroup() {
  groupGeneration++;
  unwatch?.();
  unwatch = null;
  Object.assign(remote, { members: [], proposals: [], logs: [], activity: [], membersLoaded: false, status: 'off' });
}

async function startGroup() {
  if (!state.group || !sync.configured()) return;
  stopGroup();
  kickedOut = false;
  remote.status = 'connecting';
  const gid = state.group.id;
  const generation = groupGeneration;
  let receivedActivity = false;
  try {
    if (state.account) {
      const user = await sync.authUser();
      if (generation !== groupGeneration || user?.anon || user?.email?.toLowerCase() !== state.account.email.toLowerCase()) return;
    }
    const unsubscribe = await sync.watchGroup(gid, {
      onGroup: (g) => { if (g?.name && state.group && g.name !== state.group.name) { state.group.name = g.name; save(); } refresh(); },
      onMembers: (ms) => {
        remote.members = ms; remote.membersLoaded = true; remote.status = 'live';
        reconcile(); flushOutbox(); refresh();
      },
      onActivity: (events) => {
        if (generation !== groupGeneration) return;
        const previous = new Set(remote.activity.map((x) => x.id));
        remote.activity = events.filter((x) => x.actor !== myUid());
        const newest = remote.activity[0];
        if (receivedActivity && newest && !previous.has(newest.id) && tab !== 'group') {
          toast(activityText(newest), { label: 'Group', fn: () => { tab = 'group'; render(); } });
        }
        receivedActivity = true;
        refresh();
      },
      onProposals: (ps) => { remote.proposals = ps; reconcile(); refresh(); },
      onLogs: (ls) => { remote.logs = ls; refresh(); },
      onError: (e) => {
        if (e.code === 'permission-denied') kicked();
        else { remote.status = 'offline'; refresh(); }
      },
    });
    if (generation !== groupGeneration) { unsubscribe(); return; }
    unwatch = unsubscribe;
    schedulePublish(0);
  } catch (e) {
    remote.status = 'offline';
    console.warn('[group]', e.message);
    refresh();
  }
}

// Our membership vanished (left on another device, or the group was reset).
function kicked() {
  if (kickedOut || !state.group) return;
  kickedOut = true;
  const name = state.group.name;
  stopGroup();
  state.group = null;
  save();
  render();
  toast(`You're no longer a member of ${name}`);
}

// Live group updates must not redraw under someone who is typing or mid-tap
// (a redraw between pointerdown and click would swallow the tap). Catch up afterwards.
let deferred = false, pressing = false;
function refresh() {
  const a = document.activeElement;
  const typing = a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && (view.contains(a) || modalBody.contains(a));
  if (typing || pressing) { deferred = true; return; }
  render();
}
const flushDeferred = () => { if (deferred) { deferred = false; setTimeout(refresh, 0); } };
document.addEventListener('focusout', flushDeferred);
document.addEventListener('pointerdown', () => { pressing = true; }, true);
for (const ev of ['pointerup', 'pointercancel']) {
  document.addEventListener(ev, () => { pressing = false; setTimeout(flushDeferred, 50); }, true);
}

async function enterGroup(g, how) {
  state.group = g;
  kickedOut = false;
  const n = proposeUnverified();
  save();
  await startGroup();
  pushRecentLogs();
  schedulePublish(0);
  tab = 'group';
  render();
  toast(how === 'created' ? `${g.name} created. Invite your people!` : `You joined ${g.name}${n ? ` · ${n} custom quest${n === 1 ? '' : 's'} sent for approval` : ''}`);
}

function groupError(e) {
  if (e.message === 'timeout') return "Couldn't reach the group server. Check your connection and try again.";
  if (e.code === 'permission-denied') return 'That invite is invalid. Ask for a fresh link.';
  if (e.message === 'not-configured') return "This copy of the app isn't connected to a group server.";
  return `Something went wrong (${e.code || e.message}).`;
}

async function createGroup(name) {
  try {
    const g = await sync.createGroup(name.slice(0, 40), memberPayload());
    await enterGroup(g, 'created');
  } catch (e) { toast(groupError(e)); }
}

async function joinGroup(gid, secret) {
  try {
    if (state.group && state.group.id !== gid) { await sync.leaveGroup(state.group.id).catch(() => {}); stopGroup(); }
    const g = await sync.joinGroup(gid, secret, memberPayload());
    await enterGroup(g, 'joined');
  } catch (e) { toast(groupError(e)); }
}

async function leaveGroup() {
  const g = state.group;
  if (!g || !confirm(`Leave ${g.name}? Your entries stay on this phone. Your votes stay counted.`)) return;
  try { await sync.leaveGroup(g.id); } catch (e) { if (e.code !== 'permission-denied') { toast(groupError(e)); return; } }
  stopGroup();
  state.group = null;
  commit();
  toast(`You left ${g.name}`);
}

const inviteURL = () => `${location.origin}${location.pathname}${location.search}#g=${state.group.id}.${state.group.secret}`;

function parseInvite(text) {
  const m = String(text || '').match(/[#&?]g=([\w-]{4,60})\.([\w-]{16,80})/);
  return m ? { gid: m[1], secret: m[2] } : null;
}

function openInvite(inv) {
  if (!sync.configured()) { toast("This copy of the app isn't connected to a group server."); return; }
  if (!state.profile.onboarded) { pendingInvite = inv; onboarding(); return; }
  if (state.group?.id === inv.gid) { tab = 'group'; render(); toast(`You're already in ${state.group.name}`); return; }
  openModal(`<div class="mhead"><div><div class="eyebrow">Group invite</div><h2>Join this group?</h2></div><button class="icon-btn" data-act="close" aria-label="Close">${icon("x")}</button></div>
    <p class="muted">Members will see your <b>wheel, levels, quest list</b> and your <b>quest log from the last 30 days</b>. Only shared quests and entries appear here. Notes and Only me entries stay private.</p>
    <p class="muted small">New quests and XP changes need the group's approval. Once a majority agrees, a quest earns XP.</p>
    ${state.group ? `<p class="warn small">You'll leave ${esc(state.group.name)} (one group at a time).</p>` : ''}
    <div class="row gap end mt"><button class="btn ghost" data-act="close">Not now</button><button class="btn primary" id="join-go">Join group</button></div>`);
  $('#join-go').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = 'Joining…';
    await joinGroup(inv.gid, inv.secret);
    closeModal();
  };
}

// ---------- logging ----------
function addLog(entry) {
  const before = sheet();
  const now = new Date();
  const log = { id: uid(), t: now.getTime(), date: dateKey(now), note: '', ...entry };
  state.logs.push(log);
  if (state.logs.length === 1) navigator.storage?.persist?.();
  commit();
  if (state.group && !acct.stale && !log.private) sync.pushLog(state.group.id, remoteLog(log));
  flushOutbox();
  const after = sheet();
  const undo = { label: 'Undo', fn: () => removeLog(log.id, true) };
  const st = logStatus(log, state);
  const cb = before.cats.find((c) => c.id === log.catId), ca = after.cats.find((c) => c.id === log.catId);
  if (st.status === 'pending') { vibrate(15); toast(`${log.name} logged. +${log.xp} XP once ${state.group ? 'your group approves' : 'a group approves'}`, undo); }
  else if (after.overall.level > before.overall.level) { vibrate([40, 60, 90]); levelUp(before, after); }
  else if (ca && cb && ca.level > cb.level) { vibrate([30, 40, 30]); toast(`${ca.icon} ${ca.name} reached Lv ${ca.level}!`, undo); }
  else { vibrate(15); toast(`+${st.xp} XP · ${log.name}`, undo); }
}
function logAction(id, visibility) {
  const a = state.actions.find((x) => x.id === id);
  if (!a) return;
  if (!a.private && !visibility) {
    openModal(`<div class="form"><h2>Log ${esc(a.name)}</h2>
      <p class="muted small">Who can see this entry?</p>
      <button class="btn primary wide" data-act="log" data-id="${esc(id)}" data-visibility="group">Share with group</button>
      <button class="btn ghost wide" data-act="log" data-id="${esc(id)}" data-visibility="private">Only me</button>
      <button class="btn ghost sm" data-act="close">Cancel</button></div>`);
    return;
  }
  const personal = a.private || visibility === 'private';
  if (!personal && questStatus(a, state).status === 'rejected') { toast('Your group rejected this quest. Edit its XP to propose it again.'); return; }
  closeModal();
  addLog({ actionId: a.id, catId: a.catId, name: a.name, xp: a.xp, ...(personal ? { private: true } : {}) });
}
function removeLog(id, silent) {
  const entry = state.logs.find((l) => l.id === id);
  state.logs = state.logs.filter((l) => l.id !== id);
  commit();
  if (state.group && entry && !entry.private) sync.removeLog(state.group.id, id);
  if (!silent) toast('Entry removed');
}
function levelUp(before, after) {
  const newRank = after.rank !== before.rank;
  openModal(`<div class="levelup">
    <pre class="ascii" aria-hidden="true">   ╱╲\n  ╱  ╲\n ╱ ▲▲ ╲\n╱______╲</pre>
    <div class="eyebrow">Level up</div>
    <div class="lv-huge">LV ${after.overall.level}</div>
    <p class="accent">${newRank ? `New rank unlocked: <b>${esc(after.rank)}</b>` : esc(after.rank) + ' · ' + esc(after.className)}</p>
    <p class="muted small">${after.overall.need} XP to the next level.</p>
    <button class="btn primary" data-act="close">Onward</button></div>`);
}

// ---------- views ----------
function applyTheme(accent = state.settings.accent) {
  const root = document.documentElement;
  root.dataset.theme = state.settings.theme;
  root.style.setProperty('--accent-base', accent);
  root.style.setProperty('--on-accent', onAccent(accent));
}

// a member's wheel is drawn in the colour they chose
const friendStroke = (p) => mixHex(p.a || DEFAULT_ACCENT, '#ffffff', 0.3);
const friendFill = (p) => `${p.a || DEFAULT_ACCENT}47`;

const needsMyVote = (p, d = decideProposal(p, memberIds())) => {
  const me = myUid();
  return me && p.by !== me && (p.voters || []).includes(me) && !p.votes?.[me] && d.status === 'pending';
};

// The app moved from GitHub Pages to its own address. Data in this browser belongs to the old
// address, so explain how to bring it along.
const NEW_HOME = 'https://lifeforge.web.app/';
function movedBanner() {
  if (!location.hostname.endsWith('github.io')) return '';
  return `<section class="card moved"><h2>We're now LifeForge → <a href="${NEW_HOME}">lifeforge.web.app</a></h2>
    <p class="muted small">${state.account ? 'You have an account: open the new address and sign in. Everything comes with you.'
      : 'This browser keeps your data per address. To bring it along: <b>Me → Export backup</b> here, then <b>Import backup</b> at the new address, or create an account here first and sign in there.'}</p>
    <a class="btn primary" href="${NEW_HOME}">Open lifeforge.web.app</a></section>`;
}

function render() {
  applyTheme();
  const S = sheet();
  $('#top-meta').innerHTML = state.profile.onboarded
    ? `<span class="chip">LV ${S.overall.level}</span>${S.streak ? `<span class="chip warn" title="Day streak">${icon("flame", 13)}${S.streak}</span>` : ''}${sync.configured() && (!state.account || acct.stale) ? '<button class="chip signin" data-act="account" data-mode="signin">Sign in</button>' : ''}` : '';
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  const votes = state.group ? remote.proposals.filter((p) => needsMyVote(p)).length : 0;
  const badge = $('.tabs .tbadge');
  const unread = state.group ? unreadActivity().length : 0;
  if (badge) {
    badge.textContent = unread || votes || '';
    badge.hidden = !votes && !unread;
    badge.setAttribute('aria-label', `${unread} unread notifications, ${votes} awaiting your vote`);
  }
  const views = { sheet: viewSheet, quests: viewQuests, group: viewGroup, me: viewMe };
  if (!views[tab]) tab = 'sheet';
  const showPrompt = state.profile.onboarded && ['sheet', 'quests'].includes(tab);
  const inTutorial = ['intro', 'quest', 'sheet'].includes(state.settings.tutorial);
  let prompt = '';
  if (showPrompt && inTutorial) prompt = banner('spark', 'Your first quest', 'Pick one real activity and watch your character change.', '<button class="btn primary sm" data-act="tutorial">Continue</button>');
  else if (showPrompt && !state.settings.reminderChoice) prompt = reminderPrompt();
  view.innerHTML = movedBanner() + prompt + views[tab](S);
  // Animate cards only when the user switches tab, not on every live-data redraw.
  view.classList.toggle('enter', view.dataset.tab !== undefined && view.dataset.tab !== tab);
  view.dataset.tab = tab;
  if (dialog.open && modalRefresh) modalRefresh();
}

// a slim call-to-action card: icon tile, title, one line, actions
function banner(ic, title, text, actions) {
  return `<section class="card banner"><span class="tile">${icon(ic, 20)}</span><div class="grow"><b>${title}</b><p class="muted small">${text}</p>
    <div class="row gap wrap">${actions}</div></div></section>`;
}

function avatarHTML(P, cls = '') {
  return P.avatar ? `<img class="avatar ${cls}" src="${esc(P.avatar)}" alt="">` : `<div class="avatar glyph ${cls}">${esc((P.name || '?')[0].toUpperCase())}</div>`;
}

function todayXP() {
  const today = dateKey();
  return state.logs.filter((l) => l.date === today).reduce((a, l) => a + logStatus(l, state).xp, 0);
}

function heroHTML(S) {
  const P = state.profile, O = S.overall;
  return `<section class="card hero">
    <div class="hero-top">
      <div class="ring" style="--p:${Math.min(1, Math.max(0, O.frac)).toFixed(3)}">${avatarHTML(P)}<span class="ring-lv">LV ${O.level}</span></div>
      <div class="hero-info">
        <div class="eyebrow">${esc(S.rank)} · ${esc(S.className)}</div>
        <div class="name">${esc(P.name || 'Player')}</div>
        ${P.motto ? `<div class="motto">“${esc(P.motto)}”</div>` : ''}
      </div>
    </div>
    <div class="hero-xp"><div class="row between small"><span class="muted">Next level</span><span class="num">${O.into} / ${O.need} XP</span></div>${bar(O.frac)}</div>
    <div class="hero-stats">
      <div><b class="num">${S.totalXP}</b><span>Total XP${S.pendingXP ? ` <span class="pill wait" title="Waiting for group approval">+${S.pendingXP}</span>` : ''}</span></div>
      <div><b class="num">${S.streak ? `${icon('flame', 16)}${S.streak}` : '0'}</b><span>Day streak</span></div>
      <div><b class="num">+${todayXP()}</b><span>XP today</span></div>
    </div>
  </section>`;
}

function viewSheet(S) {
  const rv = latestReview(state);
  const max = niceMax(Math.max(...S.cats.map((c) => c.value)));
  const series = [{ values: S.cats.map((c) => c.value / max), stroke: 'var(--accent-hi)', fill: 'var(--accent-fill)', dots: true }];
  if (rv && showRatings) series.push({ values: S.cats.map((c) => (rv.scores[c.id] || 0) / 10), stroke: 'var(--warn)', dashed: true, width: 1.5 });
  const wk = weekKey();
  const counts = dailyCounts(state.logs, S.dailyIds);

  return `${heroHTML(S)}
  <div class="grid2">
  <section class="card">
    <div class="row between"><h2>Character wheel</h2>${rv ? `<label class="chk small"><input type="checkbox" data-chg="ratings" ${showRatings ? 'checked' : ''}>self-rating</label>` : ''}</div>
    <div class="wheel">${wheelSVG({ axes: S.cats.map((c) => ({ label: c.name, sub: `Lv ${c.level}`, color: c.color })), series })}</div>
    <div class="legend muted small"><span><i class="ln"></i>level (outer ring = Lv ${max})</span>${rv && showRatings ? `<span><i class="ln dash"></i>self-rating ${esc(rv.week)} (/10)</span>` : ''}</div>
  </section>
  <section class="card">
    <h2>Stats</h2>
    <ul class="stats">${S.cats.map((c) => `<li><button class="stat" data-act="open-cat" data-id="${esc(c.id)}">
      ${dot(c)}<b>${esc(c.name)}</b>${bar(c.frac, c.color)}<span class="lvl" style="color:${c.color}">Lv ${c.level}</span></button></li>`).join('')}</ul>
    <p class="muted small mt">Tap an area for its quests and history.</p>
  </section>
  <section class="card">
    <div class="row between"><h2>Habit streaks</h2><span class="muted small">20 weeks</span></div>
    ${heatmapHTML(counts, S.dailyIds.length)}
  </section>
  <section class="card">
    <h2>Weekly check-in</h2>
    <p class="muted">Rate each area 1–10 for ${esc(wk)}. It overlays your wheel as a dashed line, so you can see the gap between what you log and how it feels.</p>
    <button class="btn ${state.reviews[wk] ? 'ghost' : 'primary'}" data-act="review">${state.reviews[wk] ? '✓ Rated · edit' : 'Rate this week'}</button>
  </section>
  </div>`;
}

function heatmapHTML(counts, nDaily) {
  const weeks = 20, today = new Date();
  const dow = (today.getDay() + 6) % 7;
  const start = addDays(today, -dow - (weeks - 1) * 7);
  let cells = '', total = 0, days = 0;
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i), k = dateKey(d), n = counts.get(k) ?? 0;
    const future = d > today;
    const l = n === 0 || !nDaily ? 0 : Math.max(1, Math.min(4, Math.ceil((n / nDaily) * 4)));
    if (!future) { total += n; days++; }
    cells += `<i data-l="${l}" class="${future ? 'future' : ''}" title="${fmtDay(k)} · ${n}/${nDaily}"></i>`;
  }
  const pct = days && nDaily ? Math.round((total / (days * nDaily)) * 100) : 0;
  return `<div class="heat">${cells}</div><div class="row between mt small"><span class="muted">less <i class="sw" data-l="0"></i><i class="sw" data-l="2"></i><i class="sw" data-l="4"></i> more</span><span class="accent">${pct}% of daily habits hit</span></div>`;
}

function qbtn(a, c) {
  const q = questStatus(a, state);
  const xp = q.status === 'approved' ? q.xp : a.xp;
  const cls = q.status === 'pending' || q.status === 'unverified' ? 'pending' : q.status === 'rejected' ? 'rejected' : '';
  return `<button class="qbtn ${cls}" data-act="log" data-id="${esc(a.id)}" style="--c:${c.color}"
    title="${cls === 'pending' ? 'Waiting for group approval' : cls === 'rejected' ? 'Only personal entries can earn XP for this quest' : ''}"><span>${esc(a.name)}${a.private ? pill('private') : ''}</span><b>+${xp}${cls === 'pending' ? '?' : ''}</b></button>`;
}

function xpCell(l) {
  const st = logStatus(l, state);
  if (st.status === 'private') return `<b class="accent">+${st.xp}</b>${pill(st.status)}`;
  if (st.status === 'standard' || st.status === 'approved') return `<b class="accent">+${st.xp}</b>${st.status === 'approved' ? pill('approved') : ''}`;
  if (st.status === 'rejected') return `<b class="faint strike">+${l.xp}</b>${pill('rejected')}`;
  return `<b class="muted">+${l.xp}?</b>${pill('pending')}`;
}

function logRow(l) {
  const c = catOf(l.catId) || { color: '#888', icon: '?' };
  const time = new Date(l.t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `<li class="logrow">${dot(c)}<div class="grow"><div class="lname">${esc(l.name)}</div><div class="muted small">${time}${l.note ? ` · ${icon('lock', 12)} ${esc(l.note)}` : ''}</div></div>
    <span class="xpc">${xpCell(l)}</span>
    <button class="icon-btn" data-act="note-log" data-id="${esc(l.id)}" aria-label="Edit private note">${icon("pencil", 15)}</button>
    <button class="icon-btn" data-act="del-log" data-id="${esc(l.id)}" aria-label="Delete entry">${icon("x", 16)}</button></li>`;
}

function viewQuests(S) {
  const today = dateKey();
  const todays = state.logs.filter((l) => l.date === today);
  const doneToday = new Set(todays.map((l) => l.actionId));
  const daily = state.actions.filter((a) => a.daily);
  const xpToday = todayXP();
  const doneDaily = daily.filter((a) => doneToday.has(a.id)).length;
  const logs = state.logs.filter((l) => logFilter === 'all' || l.catId === logFilter).slice().reverse();
  const shown = logs.slice(0, logLimit);
  let lastDate = '', book = '';
  for (const l of shown) {
    if (l.date !== lastDate) { book += `${lastDate ? '</ul>' : ''}<div class="daylbl">${fmtDay(l.date)}</div><ul class="logs">`; lastDate = l.date; }
    book += logRow(l);
  }
  if (shown.length) book += '</ul>';

  return `<section class="card">
    <div class="row between"><div><h2>Today</h2><p class="muted small">${fmtDay(today)}${S.streak ? ` · ${icon('flame', 13)} ${S.streak}-day streak` : ''}</p></div><span class="xp-big num">+${xpToday}<small>XP</small></span></div>
    ${daily.length ? `<div class="row gap mt">${bar(doneDaily / daily.length)}<span class="muted small nowrap num">${doneDaily}/${daily.length} daily</span></div>` : ''}
    <div class="chips">${daily.map((a) => { const c = catOf(a.catId); const on = doneToday.has(a.id); const q = questStatus(a, state);
      return `<button class="hchip ${on ? 'on' : ''}" data-act="toggle-daily" data-id="${esc(a.id)}" style="--c:${c.color}" aria-pressed="${on}">
        <span class="box">${on ? icon('check', 14) : ''}</span><span class="grow">${esc(a.name)}</span><small class="num">+${q.status === 'approved' ? q.xp : a.xp}${q.status === 'pending' ? '?' : ''}</small></button>`; }).join('') || '<p class="muted">No daily habits yet. Mark a quest as “daily” in Me → Categories.</p>'}</div>
  </section>
  <section class="card">
    <div class="row between"><h2>Quests</h2><button class="btn ghost sm" data-act="custom">${icon('plus', 16)} Custom</button></div>
    <p class="muted small">Tap a quest to log it. Quests marked <b>?</b> wait for your group's vote and earn XP once approved.</p>
    ${S.cats.map((c) => { const acts = state.actions.filter((a) => a.catId === c.id && !a.daily);
      return `<div class="qcat" style="--c:${c.color}"><button class="qhead" data-act="open-cat" data-id="${esc(c.id)}">${dot(c)}<span class="grow"><b>${esc(c.name)}</b><span class="muted small num">Lv ${c.level} · ${c.into}/${c.need} XP</span></span>${icon('right', 16)}</button>
      <div class="qgrid">${acts.map((a) => qbtn(a, c)).join('')}<button class="qbtn add" data-act="custom" data-cat="${esc(c.id)}" style="--c:${c.color}">${icon('plus', 14)} Other</button></div></div>`; }).join('')}
  </section>
  <section class="card">
    <div class="row between"><h2>Log book</h2>
      <select data-chg="logfilter" aria-label="Filter by area"><option value="all">All areas</option>${state.categories.map((c) => `<option value="${esc(c.id)}" ${logFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    ${book || '<p class="muted">Nothing logged yet. Tap a quest above to earn your first XP.</p>'}
    ${logs.length > logLimit ? '<button class="btn ghost" data-act="more">Show more</button>' : ''}
  </section>`;
}

// ----- group -----
function myPayload() {
  const shared = sharedProgress(state);
  return buildShare(shared, computeSheet(shared), { includeRatings: state.settings.shareRatings });
}

// member doc -> card payload, validated like any untrusted input
function memberAsCard(m) {
  const sh = m.sheet || {};
  return sanitizeShare({
    v: 1, id: m.id, n: m.name, m: m.motto, a: m.accent, l: sh.l, f: sh.f, x: sh.x, s: sh.s, k: sh.k, r: sh.r,
    t: Math.floor((m.updatedAt || 0) / 1000), c: (m.cats || []).map((c) => [c.n, c.c, c.i, c.v]),
  });
}

function friendCard(p, { compact = false, note = '' } = {}) {
  const max = niceMax(Math.max(...p.c.map((c) => c[3])));
  const series = [{ values: p.c.map((c) => c[3] / max), stroke: friendStroke(p), fill: friendFill(p), dots: true }];
  return `<div class="fcard ${compact ? 'compact' : ''}">
    <div class="fwheel">${wheelSVG({ axes: p.c.map(([n, color, , v]) => ({ label: n, sub: `Lv ${Math.floor(v)}`, color })), series, labels: !compact })}</div>
    <div class="finfo">
      <div class="row between"><b class="fname">${esc(p.n)}</b><span class="lv sm">LV ${p.l}</span></div>
      <div class="accent small">${esc(p.r || rankFor(p.l))} · ${esc(p.k)}</div>
      <div class="muted small">${p.x} XP${p.s ? ` · ${p.s}-day streak` : ''}${note ? ` · ${note}` : ''}</div>
      ${p.m && !compact ? `<div class="motto">“${esc(p.m)}”</div>` : ''}
    </div></div>`;
}

const tally = (d) => (d.waiting ? 'waiting for members to join' : `${d.yes}/${d.need} yes needed · ${d.no} no`);
const memberName = (id) => (id === myUid() ? 'You' : remote.members.find((m) => m.id === id)?.name || 'A former member');

function remoteLogStatus(l) {
  if (!l.proposalId && DEFAULT_XP[l.actionId] === l.xp) return { status: 'standard', xp: l.xp };
  if (l.proposalId) {
    const p = remote.proposals.find((x) => x.id === l.proposalId);
    if (!p) return { status: 'pending', xp: 0 };
    const d = decideProposal(p, memberIds());
    return d.status === 'approved' ? { status: 'approved', xp: d.xp } : { status: d.status, xp: 0 };
  }
  const q = remote.members.find((m) => m.id === l.uid)?.quests?.find((x) => x.id === l.actionId);
  return q ? { status: q.st, xp: ['standard', 'approved'].includes(q.st) ? q.x : 0 } : { status: 'unverified', xp: 0 };
}

function remoteXP(l) {
  const st = remoteLogStatus(l);
  if (st.status === 'private') return `<b class="accent">+${st.xp}</b>${pill(st.status)}`;
  if (st.status === 'standard' || st.status === 'approved') return `<b class="accent">+${st.xp}</b>`;
  if (st.status === 'rejected') return `<b class="faint strike">+${l.xp}</b>${pill('rejected')}`;
  return `<b class="muted">+${l.xp}?</b>${pill('pending')}`;
}

function voteCard(p, d) {
  const color = remote.members.find((m) => m.id === p.by)?.accent || 'var(--accent)';
  return `<div class="vote" style="--c:${isHex(color) ? color : 'var(--accent)'}">
    <div class="row between"><b>${esc(p.name)}</b><span class="muted small">${esc(p.catName)}</span></div>
    <div class="muted small">${esc(memberName(p.by))} proposes <b class="accent">+${p.xp} XP</b> · ${p.kind === 'once' ? 'one-off' : 'reusable quest'}${p.daily ? ' · daily' : ''}</div>
    <div class="muted small">${tally(d)}</div>
    <form class="row gap mt" data-submit="vote" data-id="${esc(p.id)}">
      <label class="xpin">your XP<input name="xp" type="number" min="1" max="100" value="${p.xp}" aria-label="XP you think it's worth"></label>
      <span class="grow"></span>
      <button type="button" class="btn danger sm" data-act="vote-no" data-id="${esc(p.id)}">Reject</button>
      <button class="btn primary sm">Approve</button>
    </form></div>`;
}

function propRow(p, d) {
  const me = myUid();
  const st = d.status === 'approved' ? `<span class="pill ok">✓ +${d.xp}</span>` : d.status === 'rejected' ? '<span class="pill no">rejected</span>' : '<span class="pill wait">voting</span>';
  const mine = p.votes?.[me];
  return `<li class="prow"><div class="grow"><div><b>${esc(p.name)}</b> ${st}</div>
    <div class="muted small">${esc(memberName(p.by))} · ${esc(p.catName)} · proposed +${p.xp}${d.status === 'pending' ? ` · ${tally(d)}` : ''}${mine ? ` · you voted ${mine.ok ? `yes (+${mine.xp})` : 'no'}` : ''}</div></div>
    ${p.by === me && d.status === 'pending' ? `<button class="btn ghost sm" data-act="withdraw" data-id="${esc(p.id)}">Withdraw</button>` : ''}</li>`;
}

const readKey = () => `lifeforge.read.${myUid()}.${state.group?.id}`;
function readActivity() {
  try { return new Set(JSON.parse(localStorage.getItem(readKey()) || '[]')); } catch { return new Set(); }
}
function unreadActivity() {
  const seen = readActivity();
  return remote.activity.filter((event) => !seen.has(event.id));
}
function activityText(event) {
  return `${memberName(event.actor)} ${event.kind === 'proposal' ? 'proposed' : 'voted on'} “${event.name}”`;
}
function activityCard() {
  const seen = readActivity();
  return `<section class="card"><div class="row between wrap"><h2>Notifications</h2>
    ${unreadActivity().length ? '<button class="btn ghost sm" data-act="read-activity">Mark all read</button>' : ''}</div>
    ${remote.activity.length ? `<details ${unreadActivity().length ? 'open' : ''}><summary class="small">Recent group activity (${remote.activity.length})</summary>
      <ul class="plist">${remote.activity.map((event) => `<li class="prow"><div class="grow">${esc(activityText(event))}
        ${seen.has(event.id) ? '' : '<span class="pill">New</span>'}</div><small>${agoMs(event.at?.toMillis() || Date.now())}</small></li>`).join('')}</ul></details>`
      : '<p class="muted small">New proposals and votes from other members appear here.</p>'}</section>`;
}

function viewGroup() {
  if (acct.stale && state.account) return `<section class="card"><h2>Sign in to your group</h2>
    <p class="muted small">Your session has expired. Sign in again to view group activity.</p>
    <button class="btn primary" data-act="account" data-mode="signin">Sign in</button></section>`;
  const shareCard = `<section class="card"><h2>Image card</h2><p class="muted small">A picture of your wheel and levels for anywhere, e.g. WhatsApp status.</p>
    <button class="btn ghost" data-act="share-image">Share image card</button></section>`;
  if (!sync.configured()) {
    return `<section class="card"><h2>Groups</h2><p class="muted">Groups aren't switched on for this copy of the app yet. Whoever hosts it needs to connect a free Firebase project (README → “Turn on groups”).</p></section>${shareCard}`;
  }
  if (!state.group) {
    return `<section class="card">
      <h2>Your group</h2>
      <p class="muted">A group is your party. Members see each other's <b>wheels, levels, quest lists</b> and <b>quest logs from the last 30 days</b>. Your group sees shared progress only. Notes and Only me entries stay private.</p>
      <p class="muted small">The ${Object.keys(DEFAULT_XP).length} standard quests count straight away. A new shared quest or shared XP change goes to the <b>council</b>: it earns XP once a majority of the group approves, at the XP the group agrees on.</p>
      <form data-submit="create-group" class="mt"><label>Group name<input name="gname" maxlength="40" required placeholder="e.g. Night Owls" autocomplete="off"></label>
        <button class="btn primary mt">Create group</button></form>
    </section>
    <section class="card">
      <h2>Have an invite?</h2>
      <form class="row gap" data-submit="join-group"><input name="invite" class="grow" placeholder="Paste invite link" aria-label="Invite link" autocomplete="off"><button class="btn primary">Join</button></form>
      <p class="muted small mt">Opening an invite link in this app works too.</p>
    </section>${shareCard}`;
  }

  const me = myUid();
  const ids = memberIds();
  const members = remote.members.map((m) => ({ m, p: memberAsCard(m) })).filter((x) => x.p).sort((a, b) => b.p.l - a.p.l || b.p.x - a.p.x);
  const props = remote.proposals.map((p) => ({ p, d: decideProposal(p, ids) }));
  const toVote = props.filter(({ p, d }) => needsMyVote(p, d));
  const waiting = props.filter(({ p, d }) => d.status === 'pending' && !needsMyVote(p, d));
  const decided = props.filter(({ d }) => d.status !== 'pending').slice(0, 8);
  const outbox = Object.keys(state.outbox).length;
  const status = { live: '● live', connecting: 'connecting…', offline: 'offline · will sync', off: 'offline' }[remote.status] || '';

  return `<section class="card ghead">
    <div class="row between"><div><div class="eyebrow">Group</div><h2 class="gname">${esc(state.group.name)}</h2></div>
      <span class="chip ${remote.status === 'live' ? '' : 'warn'}">${status}</span></div>
    <p class="muted small">${members.length} member${members.length === 1 ? '' : 's'} · majority vote decides new quests</p>
    <div class="row gap wrap mt">
      <button class="btn primary" data-act="invite">Invite</button>
      <button class="btn ghost" data-act="copy-invite">Copy link</button>
      <button class="btn ghost" data-act="share-image">Image card</button>
      <button class="btn danger" data-act="leave-group">Leave</button>
    </div>
  </section>
  <section class="card">
    <div class="row between"><h2>Council</h2><span class="muted small">${toVote.length} need${toVote.length === 1 ? 's' : ''} your vote</span></div>
    ${toVote.map(({ p, d }) => voteCard(p, d)).join('') || '<p class="muted">Nothing to vote on right now.</p>'}
    ${outbox ? `<p class="muted small">${outbox} of your proposal${outbox === 1 ? '' : 's'} will be sent when you're back online.</p>` : ''}
    ${waiting.length ? `<h3>Voting</h3><ul class="plist">${waiting.map(({ p, d }) => propRow(p, d)).join('')}</ul>` : ''}
    ${decided.length ? `<h3>Decided</h3><ul class="plist">${decided.map(({ p, d }) => propRow(p, d)).join('')}</ul>` : ''}
  </section>
  ${activityCard()}
  <section class="card">
    <h2>Members</h2>
    <div class="party">${members.map(({ m, p }) => `<button class="pmember" data-act="open-member" data-id="${esc(m.id)}">${friendCard(p, { compact: true, note: m.id === me ? 'you' : `active ${agoMs(m.updatedAt || 0)}` })}</button>`).join('')
      || '<p class="muted">Loading members…</p>'}</div>
  </section>
  <section class="card">
    <h2>Activity</h2>
    ${remote.logs.length ? `<ul class="logs">${remote.logs.slice(0, 30).map((l) => {
      const m = remote.members.find((x) => x.id === l.uid);
      return `<li class="logrow"><span class="dot sm" style="--c:${isHex(m?.accent) ? m.accent : 'var(--accent)'}">${esc((m?.name || '?')[0].toUpperCase())}</span>
        <div class="grow"><div><b>${esc(m?.name || 'Former member')}</b> · ${esc(l.name)}</div><div class="muted small">${esc(l.catName)} · ${agoMs(l.t)}</div></div>${remoteXP(l)}</li>`;
    }).join('')}</ul>` : '<p class="muted">No activity in the last 30 days.</p>'}
  </section>`;
}

function openMember(id) {
  const m = remote.members.find((x) => x.id === id);
  const p = m && memberAsCard(m);
  if (!p) { closeModal(); return; }
  const S = sheet();
  const isMe = id === myUid();
  const mine = new Map(S.cats.map((c) => [c.name.toLowerCase(), c]));
  const shared = isMe ? 0 : p.c.filter((c) => mine.has(c[0].toLowerCase())).length;
  const max = niceMax(Math.max(...p.c.map((c) => c[3]), ...(shared ? S.cats.map((c) => c.value) : [0])));
  const series = [{ values: p.c.map((c) => c[3] / max), stroke: friendStroke(p), fill: friendFill(p), dots: true }];
  if (shared >= 3) series.push({ values: p.c.map((c) => (mine.get(c[0].toLowerCase())?.value || 0) / max), stroke: 'var(--accent-hi)', dashed: true, width: 1.8 });
  const quests = Array.isArray(m.quests) ? m.quests : [];
  const byCat = new Map();
  for (const q of quests) { if (!byCat.has(q.c)) byCat.set(q.c, []); byCat.get(q.c).push(q); }
  const logs = remote.logs.filter((l) => l.uid === id).slice(0, 40);
  let lastDate = '', book = '';
  for (const l of logs) {
    if (l.date !== lastDate) { book += `${lastDate ? '</ul>' : ''}<div class="daylbl">${fmtDay(l.date)}</div><ul class="logs">`; lastDate = l.date; }
    book += `<li class="logrow"><div class="grow"><div>${esc(l.name)}</div><div class="muted small">${esc(l.catName)}</div></div>${remoteXP(l)}</li>`;
  }
  if (logs.length) book += '</ul>';
  const pending = m.sheet?.p ? ` · +${clampInt(m.sheet.p, 0, 1e6, 0)} XP pending` : '';

  openModal(`<div class="mhead"><div><h2>${esc(p.n)}${isMe ? ' <span class="muted small">(you)</span>' : ''}</h2>
      <div class="accent small">${esc(p.r)} · ${esc(p.k)} · LV ${p.l}</div></div><button class="icon-btn" data-act="close" aria-label="Close">${icon("x")}</button></div>
    <div class="wheel">${wheelSVG({ axes: p.c.map(([n, color, , v]) => ({ label: n, sub: `Lv ${Math.floor(v)}`, color })), series })}</div>
    ${shared >= 3 ? `<div class="legend muted small"><span><i class="ln" style="border-color:${friendStroke(p)}"></i>${esc(p.n)}</span><span><i class="ln dash" style="border-color:var(--accent-hi)"></i>you</span></div>` : ''}
    <p class="muted small">${p.x} XP${pending}${p.s ? ` · ${p.s}-day streak` : ''}</p>
    ${p.m ? `<div class="motto">“${esc(p.m)}”</div>` : ''}
    <h3>Quests</h3>
    ${[...byCat].map(([cat, qs]) => `<div class="mq"><div class="muted small">${esc(cat)}</div><div class="qgrid">${qs.map((q) =>
      `<span class="qtag ${q.st === 'rejected' ? 'rejected' : ''}">${esc(q.n)} <b>+${clampInt(q.x, 0, 100, 0)}</b>${q.d ? ' <small class="muted">daily</small>' : ''} ${pill(q.st)}</span>`).join('')}</div></div>`).join('') || '<p class="muted">No quests shared yet.</p>'}
    <h3>Last 30 days</h3>
    ${book || '<p class="muted">Nothing logged in the last 30 days.</p>'}
    <div class="row gap end mt"><button class="btn ghost" data-act="close">Close</button></div>`, { refresh: () => openMember(id) });
}

async function copyText(text, msg = 'Link copied') {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this link:', text); }
}

// ----- me / settings -----
// The same XP engine drives the preview and the real sheet. A preview never writes a log.
const tutorialEntryId = () => 'intro-' + state.profile.id;
function tutorialChoices() {
  const picks = ['study', 'exercise', 'catchup'].map((id) => state.actions.find((a) => a.id === id)).filter(Boolean);
  const choices = [...new Set([...picks, ...state.actions])].slice(0, 3);
  const cat = state.categories[0];
  return choices.length ? choices : [{ id: 'intro-practice', name: 'Practiced a skill', catId: cat.id, xp: 1 }];
}

function showTutorial(step) {
  const settings = state.settings;
  const steps = ['intro', 'quest', 'sheet'];
  if (!steps.includes(step)) step = steps.includes(settings.tutorial) ? settings.tutorial : 'intro';
  settings.tutorial = step;
  const choices = tutorialChoices();
  const selected = choices.find((a) => a.id === settings.tutorialAction) || choices[0];
  settings.tutorialAction = selected.id;
  save();
  const logged = state.logs.find((l) => l.id === tutorialEntryId());
  const go = (next, label, primary = false) => `<button class="btn ${primary ? 'primary' : 'ghost'} wide" data-act="tutorial" data-step="${next}">${label}</button>`;
  let content;
  if (step === 'intro') {
    content = `<h2>You’re the character</h2>
      <p>In a game or manhwa, a character grows by training. Here, the training is something you actually do: study, move your body, or show up for a friend.</p>
      <div class="tutorial-example"><b>${esc(selected.name)}</b><span>+${selected.xp} experience points (XP) in ${esc(catOf(selected.catId).name)}</span></div>
      <p class="muted small">Each quest adds XP to a life area and to your overall level. Try one to see how it works.</p>
      ${go('quest', 'Try a quest', true)}`;
  } else if (step === 'quest') {
    content = `<h2>Pick one activity</h2>
      <p>Choose something you did today, or preview an example.</p>
      <fieldset class="tutorial-choices"><legend class="small">Activity</legend>${choices.map((a) => `<label>
        <input type="radio" name="tutorial-action" value="${esc(a.id)}" ${a.id === selected.id ? 'checked' : ''}>
        <span>${esc(a.name)}<small>${esc(catOf(a.catId).name)}</small></span><b>+${a.xp} XP</b></label>`).join('')}</fieldset>
      ${go('sheet', 'Preview XP', true)}
      ${settings.tutorialLogged || logged ? '<p class="muted small">You’ve already logged your tutorial quest. You can preview any example.</p>'
        : '<button class="btn ghost wide" data-act="tutorial-log">I did this today · Log privately</button>'}
      ${go('intro', 'Back')}`;
  } else {
    const real = logged && settings.tutorialResult === 'saved';
    const entry = real ? logged : { ...selected, actionId: selected.id, private: true, date: dateKey() };
    const before = real ? computeSheet({ ...state, logs: state.logs.filter((l) => l.id !== logged.id) }) : sheet();
    const after = real ? sheet() : computeSheet({ ...state, logs: [...state.logs, entry] });
    const cat = after.cats.find((c) => c.id === entry.catId);
    const old = before.cats.find((c) => c.id === cat.id);
    const max = niceMax(Math.max(...after.cats.map((c) => c.value)));
    const wheel = wheelSVG({ axes: after.cats.map((c) => ({ label: c.name, color: c.color })),
      series: [{ values: after.cats.map((c) => c.value / max), stroke: 'var(--accent-hi)', fill: 'var(--accent-fill)', dots: true }] });
    content = `<h2>${real ? 'Your quest is on the sheet' : 'See your XP grow'}</h2>
      <p>${esc(entry.name)} adds <b>${entry.xp} XP</b> to ${esc(cat.name)} and your overall level.</p>
      <div class="tutorial-stats"><div><span>${esc(cat.name)}</span><b>${old.xp} → ${cat.xp} XP</b></div>
        <div><span>Character · Lv ${after.overall.level}</span><b>${before.totalXP} → ${after.totalXP} XP</b></div></div>
      <div>${bar(cat.frac, cat.color)}<small>${cat.need - cat.into} more XP to reach ${esc(cat.name)} Lv ${cat.level + 1}.</small></div>
      <div class="tutorial-wheel">${wheel}</div>
      <p class="muted small">Each spoke is a life area. As you earn XP there, its point moves outward. ${real ? 'This entry is private.' : 'This is a preview. Your actual XP stays the same.'}</p>
      <p>Next time, open <b>Quests</b> after an activity. Visit <b>Sheet</b> to see your progress. You can explore groups whenever you’re ready.</p>
      <button class="btn primary wide" data-act="tutorial-end" data-result="done">Open my sheet</button>
      ${go('quest', 'Back')}`;
  }
  openModal(`<section class="tutorial"><div class="row between"><span class="small muted">Getting started · ${steps.indexOf(step) + 1} of 3</span>
    <button class="auth-link" data-act="tutorial-end" data-result="skipped">Skip tutorial</button></div>${content}</section>`);
  const heading = modalBody.querySelector('h2');
  heading.tabIndex = -1; heading.focus();
}

function logTutorialQuest() {
  if (state.settings.tutorial !== 'quest' || state.settings.tutorialLogged) return;
  const action = tutorialChoices().find((a) => a.id === state.settings.tutorialAction);
  if (!action) return;
  const existing = state.logs.find((l) => l.id === tutorialEntryId());
  // A repeat of a daily activity already logged today should not award XP twice.
  if (!existing && action.daily && state.logs.some((l) => l.actionId === action.id && l.date === dateKey())) {
    toast('You already logged this habit today. Choose another or preview its XP.');
    return;
  }
  state.settings.tutorialLogged = true;
  state.settings.tutorial = 'sheet';
  if (!existing) addLog({ id: tutorialEntryId(), name: action.name, catId: action.catId, actionId: action.id, xp: action.xp, private: true });
  state.settings.tutorialResult = 'saved';
  showTutorial('sheet');
}

// ----- reminders + notifications -----
// Push (via the LifeForge Worker) is the main path: it reaches the phone even with the app closed,
// and the same switch carries group alerts. Calendar events stay as a fallback for devices
// without web push.
const REMINDER_PRESETS = ['07:00', '12:30', '18:00', '20:00', '21:30'];
const fmtTime = (t) => { const [h, m] = t.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
const PUSH_ERRORS = {
  blocked: 'Notifications are blocked for LifeForge. Allow them in your phone’s settings, then try again.',
  dismissed: 'No problem. Tap the button again when you’re ready to allow notifications.',
  timeout: 'Couldn’t reach the server. Check your connection and try again.',
  lost: 'This device’s notification permission was reset. Turn notifications on again.',
};
const pushError = (e) => PUSH_ERRORS[e?.message] || 'Something went wrong turning on notifications. Try again.';
const installSteps = `<ol class="steps small">
  <li>Open <b>lifeforge.web.app</b> in <b>Safari</b> and tap <b>Share</b> ${icon('share', 15)}</li>
  <li>Choose <b>Add to Home Screen</b></li>
  <li>Open LifeForge from your Home Screen and turn on reminders there</li></ol>`;

function reminderPrompt() {
  const how = push.availability() === 'off' ? 'Add a daily reminder to your calendar in one tap.' : 'Get a daily nudge to log your quests.';
  return banner('bell', 'When do you want to log?', how,
    '<button class="btn primary sm" data-act="reminder">Pick a time</button><button class="btn ghost sm" data-act="skip-reminder">Not now</button>');
}

function openReminder() {
  const avail = push.availability();
  const P = push.prefs();
  const saved = validTime(state.settings.reminderChoice) ? state.settings.reminderChoice : '';
  let time = roundTime((P.on && P.time) || saved || '20:00');
  const calendar = `
    <a class="btn wide ${avail === 'off' || avail === 'unsupported' ? 'primary' : 'ghost'} cal" data-cal="device" target="_blank" rel="noopener">${icon('calendar')} Add to my calendar</a>
    <a class="btn wide ghost sm cal" data-cal="google" target="_blank" rel="noopener">Use Google Calendar</a>`;
  let main;
  if (avail === 'ready') {
    main = `<label class="chk mt"><input type="checkbox" name="pgroups" ${P.groups ? 'checked' : ''}> Also notify me about group votes</label>
      <div class="stack"><button type="button" class="btn primary wide" data-push="on">${icon('bell')} ${P.on ? 'Save reminder' : 'Turn on reminders'}</button></div>
      ${push.blocked() ? `<p class="note small">${PUSH_ERRORS.blocked}</p>` : ''}
      <details class="help small"><summary>Prefer your calendar?</summary><div class="stack">${calendar}</div></details>`;
  } else if (avail === 'install') {
    main = `<div class="note small"><b>On iPhone, notifications need LifeForge on your Home Screen.</b>${installSteps}</div>
      <details class="help small"><summary>Use your calendar instead</summary><div class="stack">${calendar}</div></details>`;
  } else {
    main = `<div class="stack">${calendar}</div>`;
  }
  openModal(`<div class="mhead"><div><div class="eyebrow">Daily reminder</div><h2>When do you want to log?</h2></div><button class="icon-btn" data-act="close" aria-label="Close">${icon('x')}</button></div>
    <p class="muted small">${avail === 'ready' ? 'LifeForge will send a notification at this time every day, even when the app is closed.' : 'Pick a time for a daily reminder to log your quests.'}</p>
    <div class="tchips" role="radiogroup" aria-label="Reminder time">${REMINDER_PRESETS.map((t) => `<button type="button" class="tchip" data-time="${t}" role="radio">${fmtTime(t)}</button>`).join('')}</div>
    <label>Or choose your own time<input type="time" name="rtime" step="900" value="${time}"></label>
    ${main}
    <p class="small" role="status" hidden></p>`);
  const input = modalBody.querySelector('[name=rtime]');
  const status = modalBody.querySelector('[role=status]');
  const say = (text, bad) => { status.hidden = false; status.textContent = text; status.classList.toggle('err', !!bad); };
  const set = (t) => {
    if (!validTime(t)) return;
    time = roundTime(t);
    if (input.value !== time) input.value = time;
    modalBody.querySelectorAll('.tchip').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.time === time)));
    const g = modalBody.querySelector('[data-cal=google]'), d = modalBody.querySelector('[data-cal=device]');
    if (g) g.href = googleCalendarUrl(time);
    if (d) d.href = calendarFilePath(time);
  };
  set(time);
  modalBody.querySelectorAll('.tchip').forEach((b) => { b.onclick = () => set(b.dataset.time); });
  input.onchange = () => set(input.value);
  modalBody.querySelectorAll('[data-cal]').forEach((a) => {
    a.onclick = () => {
      state.settings.reminderChoice = time;
      save();
      say(`Set for ${fmtTime(time)} every day. Save the event in your calendar to finish.`);
      setTimeout(render, 0);
    };
  });
  const btn = modalBody.querySelector('[data-push=on]');
  if (btn) {
    btn.onclick = () => {
      const groups = modalBody.querySelector('[name=pgroups]').checked;
      btn.disabled = true;
      btn.textContent = 'Turning on…';
      // enable() asks for permission first thing, while this tap still counts as a user gesture.
      (push.prefs().on ? push.update({ remind: true, groups, time }) : push.enable({ remind: true, groups, time }))
        .then(() => {
          state.settings.reminderChoice = time; save(); render();
          say(`Done. You’ll get a reminder at ${fmtTime(time)} every day.`);
          btn.innerHTML = `${icon('check')} Reminder saved`;
        })
        .catch((e) => { say(pushError(e), true); btn.disabled = false; btn.innerHTML = `${icon('bell')} Try again`; });
    };
  }
}

function reminderCard() {
  const avail = push.availability();
  const P = push.prefs();
  const t = state.settings.reminderChoice;
  if (avail === 'ready' && P.on) {
    return `<section class="card" id="notif-card"><div class="row gap"><span class="tile">${icon('bell', 20)}</span><div class="grow"><h2>Notifications</h2>
      <p class="muted small">On for this device.</p></div></div>
      <label class="chk mt"><input type="checkbox" data-chg="push-remind" ${P.remind ? 'checked' : ''}> Daily reminder at <b>${fmtTime(P.time)}</b></label>
      <label class="chk mt"><input type="checkbox" data-chg="push-groups" ${P.groups ? 'checked' : ''}> Group votes and new quests</label>
      <div class="row gap wrap mt"><button class="btn ghost sm" data-act="reminder">Change time</button>
      <button class="btn ghost sm" data-act="push-test">Send a test</button>
      <button class="btn ghost sm" data-act="push-off">Turn off</button></div>
      <p class="small" role="status" hidden></p></section>`;
  }
  if (avail === 'ready') {
    return `<section class="card" id="notif-card"><div class="row gap"><span class="tile">${icon('bell', 20)}</span><div class="grow"><h2>Notifications</h2>
      <p class="muted small">A daily reminder to log your quests, and alerts when your group proposes or votes.</p></div></div>
      <button class="btn primary mt" data-act="reminder">Turn on notifications</button></section>`;
  }
  if (avail === 'install') {
    return `<section class="card" id="notif-card"><div class="row gap"><span class="tile">${icon('bell', 20)}</span><div class="grow"><h2>Notifications</h2>
      <p class="muted small">On iPhone, LifeForge can notify you once it’s on your Home Screen.</p></div></div>${installSteps}
      <button class="btn ghost sm mt" data-act="reminder">Use my calendar instead</button></section>`;
  }
  return `<section class="card"><div class="row gap"><span class="tile">${icon('bell', 20)}</span><div class="grow"><h2>Daily reminder</h2>
    <p class="muted small">${validTime(t) ? `Every day at <b>${fmtTime(t)}</b>, in your calendar.` : 'A daily nudge to log your quests, in your own calendar.'}</p></div></div>
    <button class="btn ${validTime(t) ? 'ghost' : 'primary'} mt" data-act="reminder">${validTime(t) ? 'Change time' : 'Set a reminder'}</button></section>`;
}

function notifStatus(text, bad) {
  const s = document.querySelector('#notif-card [role=status]');
  if (!s) { toast(text); return; }
  s.hidden = false; s.textContent = text; s.classList.toggle('err', !!bad);
}

function viewMe() {
  const P = state.profile;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches;
  return `<section class="card">
    <h2>Profile</h2>
    <div class="row gap">
      ${avatarHTML(P, 'sm')}
      <div class="grow">
        <label class="btn ghost sm">Change portrait<input type="file" accept="image/*" data-chg="avatar" hidden></label>
        ${P.avatar ? '<button class="btn ghost sm" data-act="rm-avatar">Remove</button>' : ''}
        <p class="muted small">Your group never sees your portrait.</p>
      </div>
    </div>
    <label>Name<input data-chg="name" maxlength="40" value="${esc(P.name)}"></label>
    <label>Motto <small class="muted">(your group sees it)</small><input data-chg="motto" maxlength="80" value="${esc(P.motto)}" placeholder="e.g. Fear is your ego"></label>
    <label>Theme<select data-chg="theme">${['dark', 'light', 'auto'].map((t) => `<option ${state.settings.theme === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Accent colour <small class="muted">(also colours your wheel on your group's screens)</small></label>
    <div class="swatches" role="radiogroup" aria-label="Accent colour">
      ${ACCENT_PRESETS.map(([n, c]) => `<button class="swatch ${state.settings.accent === c ? 'on' : ''}" data-act="accent" data-c="${c}" style="--sw:${c}" role="radio" aria-checked="${state.settings.accent === c}" title="${n}" aria-label="${n}"></button>`).join('')}
      <label class="swatch custom ${ACCENT_PRESETS.some(([, c]) => c === state.settings.accent) ? '' : 'on'}" style="--sw:${esc(state.settings.accent)}" title="Custom colour">
        <span aria-hidden="true">+</span><input type="color" data-chg="accent" value="${esc(state.settings.accent)}" aria-label="Custom accent colour"></label>
    </div>
  </section>
  <section class="card"><h2>Getting started</h2>
    <p class="muted small">Try a quest and see how it changes your character.</p>
    <button class="btn ghost" data-act="tutorial" data-step="intro">Open tutorial</button></section>
  ${accountCard()}
  ${reminderCard()}
  <section class="card">
    <div class="row between"><h2>Categories</h2><button class="btn ghost sm" data-act="edit-cat" ${state.categories.length >= 12 ? 'disabled' : ''}>+ New</button></div>
    <p class="muted small">Each category is one spoke of your wheel with its own quests and level. You need 3–12. Choose Only me when adding a quest to keep it private. Shared custom quests go to your group for approval.</p>
    <ul class="catlist">${state.categories.map((c, i) => `<li>${dot(c, 'sm')}<div class="grow"><b>${esc(c.name)}</b><div class="muted small">${esc(c.archetype || '—')} · ${state.actions.filter((a) => a.catId === c.id).length} quests</div></div>
      <button class="icon-btn" data-act="move-cat" data-id="${esc(c.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${icon("up", 16)}</button>
      <button class="icon-btn" data-act="move-cat" data-id="${esc(c.id)}" data-dir="1" ${i === state.categories.length - 1 ? 'disabled' : ''} aria-label="Move down">${icon("down", 16)}</button>
      <button class="btn ghost sm" data-act="edit-cat" data-id="${esc(c.id)}">Edit</button></li>`).join('')}</ul>
  </section>
  <section class="card">
    <h2>Data</h2>
    <p class="muted small">Your full history (${state.logs.length} entries) lives in this browser${state.account ? ' and in your account' : ''}.${state.group ? ' Your group sees shared quests and the last 30 days of shared entries.' : ''} ${state.account ? 'A backup file is still a handy offline copy.' : 'Export a backup now and then, or create an account to sync your devices.'}</p>
    <div class="row gap wrap">
      <button class="btn primary" data-act="export">Export backup</button>
      <label class="btn ghost">Import backup<input type="file" accept="application/json,.json" data-chg="import" hidden></label>
      <button class="btn danger" data-act="reset">Erase everything</button>
    </div>
  </section>
  ${installEvt || ios ? `<section class="card"><h2>Install</h2>${installEvt ? '<button class="btn primary" data-act="install">Install app</button>'
    : '<p class="muted">On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b>.</p>'}</section>` : ''}
  <section class="card">
    <h2>How XP works</h2>
    <p class="muted small">Every quest you log earns XP for its area and for your overall level. Your overall level needs 100 XP, then 25 more each level. Each area levels separately: 20 XP, then 10 more each level. Your streak counts the days you hit at least 3 daily habits. Your <b>class</b> is the archetype of your strongest area. Two close leaders make a hybrid, and a balanced wheel makes a Polymath.</p>
    <p class="muted small"><b>Group agreement:</b> the standard quests count straight away. A new quest or an XP change earns XP once a majority of your group (you included) approves it. The agreed XP is the median of your XP and every approver's suggestion. Entries for a rejected quest are void.</p>
    <p class="muted small">Ranks: ${['Novice 1', 'Initiate 3', 'Apprentice 5', 'Journeyman 8', 'Adept 12', 'Expert 17', 'Veteran 23', 'Master 30', 'Grandmaster 40', 'Legend 50'].join(' · ')}</p>
    <p class="faint small">LifeForge v${VERSION} · Build yourself. Build together.</p>
  </section>`;
}

function editCategory(id) {
  const isNew = !id;
  const orig = isNew ? null : catOf(id);
  if (!isNew && !orig) return;
  const used = new Set(state.categories.map((c) => c.color));
  const cat = isNew ? { id: uid(), name: '', color: SPARE_COLORS.find((c) => !used.has(c)) || '#888888', archetype: '', icon: '*' } : { ...orig };
  let acts = isNew ? [] : state.actions.filter((a) => a.catId === id).map((a) => ({ ...a }));

  const draw = () => {
    openModal(`<form id="catform" class="form">
      <div class="mhead"><h2>${isNew ? 'New category' : 'Edit category'}</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${icon("x")}</button></div>
      <label>Name<input name="cname" required maxlength="24" value="${esc(cat.name)}"></label>
      <div class="row gap">
        <label class="grow">Archetype<input name="arch" maxlength="20" value="${esc(cat.archetype)}" placeholder="e.g. Scholar"></label>
        <label class="w-sm">Glyph<input name="icon" maxlength="2" value="${esc(cat.icon)}"></label>
        <label class="w-sm">Colour<input type="color" name="color" value="${esc(cat.color)}"></label>
      </div>
      <h3>Quests</h3>
      <p class="muted small">XP per completion (1–100). <b>Daily</b> quests show in Today and count toward your streak. Choose Only me when adding a quest to keep it private. Shared custom quests go to your group for approval.</p>
      <div class="acts">${acts.map((a, i) => `<div class="act-row" data-i="${i}">
        <input name="an" maxlength="40" value="${esc(a.name)}" placeholder="Quest name" aria-label="Quest name">
        <input name="ax" type="number" min="1" max="100" value="${a.xp}" aria-label="XP">
        <label class="chk small"><input type="checkbox" name="ad" ${a.daily ? 'checked' : ''}>daily</label>
        <label class="chk small"><input type="checkbox" name="personal" ${a.private ? 'checked' : ''} ${state.actions.some((x) => x.id === a.id) ? 'disabled' : ''}>Only me</label>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove quest">${icon("x", 16)}</button>
        ${a.id && state.actions.some((x) => x.id === a.id) ? `<div class="act-st">${pill(questStatus(a, state).status)}</div>` : ''}</div>`).join('')}</div>
      <button type="button" class="btn ghost sm" id="addact">+ Add quest</button>
      <div class="row gap end mt">${isNew ? '' : '<button type="button" class="btn danger" id="delcat">Delete</button><span class="grow"></span>'}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save</button></div>
    </form>`);
    const f = $('#catform');
    const read = () => {
      cat.name = f.elements.namedItem('cname').value.trim();
      cat.archetype = f.elements.namedItem('arch').value.trim();
      cat.icon = Array.from(f.elements.namedItem('icon').value.trim()).slice(0, 2).join('');
      cat.color = f.elements.namedItem('color').value;
      acts = [...f.querySelectorAll('.act-row')].map((row) => ({
        ...acts[+row.dataset.i],
        name: row.querySelector('[name=an]').value.trim(),
        xp: clampInt(row.querySelector('[name=ax]').value, 1, 100, 1),
        daily: row.querySelector('[name=ad]').checked,
        ...(row.querySelector('[name=personal]').checked ? { private: true } : {}),
      }));
    };
    $('#addact').onclick = () => { read(); acts.push({ id: uid(), catId: cat.id, name: '', xp: 3, daily: false }); draw(); document.querySelector('.act-row:last-child [name=an]')?.focus(); };
    f.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { read(); acts.splice(+b.dataset.rm, 1); draw(); }; });
    $('#delcat')?.addEventListener('click', () => {
      if (state.categories.length <= 3) { toast('Keep at least 3 categories for the wheel'); return; }
      const n = state.logs.filter((l) => l.catId === id).length;
      if (!confirm(`Delete “${orig.name}”, its quests and ${n} logged entr${n === 1 ? 'y' : 'ies'}? This can't be undone.`)) return;
      const gone = state.logs.filter((l) => l.catId === id && !l.private).map((l) => l.id);
      state.categories = state.categories.filter((c) => c.id !== id);
      state.actions = state.actions.filter((a) => a.catId !== id);
      state.logs = state.logs.filter((l) => l.catId !== id);
      if (state.group) for (const lid of gone) sync.removeLog(state.group.id, lid);
      closeModal(); commit(); toast('Category deleted');
    });
    f.onsubmit = (e) => {
      e.preventDefault(); read();
      if (!cat.name) { toast('Give the category a name'); return; }
      if (state.categories.some((c) => c.id !== cat.id && c.name.toLowerCase() === cat.name.toLowerCase())) { toast('You already have a category with that name'); return; }
      const old = new Map(state.actions.filter((a) => a.catId === cat.id).map((a) => [a.id, a]));
      let proposed = 0;
      const clean = acts.filter((a) => a.name).map((a) => {
        const o = old.get(a.id);
        const next = { ...a, catId: cat.id };
        if (next.private) return next;
        if (o && o.xp === a.xp) return next;                                  // unchanged XP: keeps its status
        if (!o && DEFAULT_XP[a.id] === a.xp) return next;                      // a standard quest
        if (o && !o.proposalId && DEFAULT_XP[a.id] === a.xp) return next;     // back to its standard XP
        if (o) next.id = uid();                                               // new XP = new quest; old entries keep their value
        next.proposalId = queueProposal({ kind: 'quest', catId: cat.id, name: a.name, xp: a.xp, daily: a.daily });
        proposed++;
        return next;
      });
      if (isNew) state.categories.push(cat);
      else state.categories = state.categories.map((c) => (c.id === cat.id ? cat : c));
      state.actions = state.actions.filter((a) => a.catId !== cat.id).concat(clean);
      for (const l of state.logs) { const a = clean.find((x) => x.id === l.actionId); if (a) l.name = a.name; }
      closeModal(); commit(); flushOutbox();
      toast(proposed ? `Saved · ${proposed} quest${proposed === 1 ? '' : 's'} sent to ${state.group ? 'your group' : 'your next group'} for approval` : isNew ? `${cat.name} added to your wheel` : 'Saved');
    };
  };
  draw();
}

function openCategory(id) {
  const S = sheet();
  const c = S.cats.find((x) => x.id === id);
  if (!c) { closeModal(); return; }
  const acts = state.actions.filter((a) => a.catId === id);
  const recent = state.logs.filter((l) => l.catId === id).slice(-8).reverse();
  openModal(`<div class="mhead">${dot(c, 'lg')}<div class="grow"><h2>${esc(c.name)}</h2><div class="muted small">${esc(c.archetype || '')} · ${c.xp} XP total</div></div>
      <div class="lv" style="color:${c.color}">Lv ${c.level}</div></div>
    <div class="row gap">${bar(c.frac, c.color)}<span class="muted small nowrap">${c.into}/${c.need}</span></div>
    <h3>Quests</h3><div class="qgrid">${acts.map((a) => qbtn(a, c)).join('')}<button class="qbtn add" data-act="custom" data-cat="${esc(c.id)}" style="--c:${c.color}">+ other</button></div>
    <h3>Recent</h3>${recent.length ? `<ul class="logs">${recent.map(logRow).join('')}</ul>` : '<p class="muted">Nothing logged here yet.</p>'}
    <div class="row gap end mt"><button class="btn ghost" data-act="edit-cat" data-id="${esc(id)}">Edit category</button><button class="btn ghost" data-act="close">Close</button></div>`,
  { refresh: () => openCategory(id) });
}

function customQuest(catId) {
  openModal(`<form id="cq" class="form">
    <div class="mhead"><h2>Custom quest</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${icon("x")}</button></div>
    <p class="muted small">Shared quests go to your group for a vote. Choose Only me to earn personal XP and keep the quest off your group wheel.</p>
    <label>Area<select name="cat">${state.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === catId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>What did you do?<input name="qname" required maxlength="40" placeholder="e.g. Fixed my bike"></label>
    <div class="row gap"><label class="w-sm">XP<input name="xp" type="number" min="1" max="100" value="3"></label>
      <label class="grow">Note <small class="muted">(private, never shared)</small><input name="note" maxlength="280"></label></div>
    <label>Visibility<select name="visibility"><option value="group">Share with group</option><option value="private">Only me</option></select></label>
    <label class="chk"><input type="checkbox" name="keep"> save as a reusable quest</label>
    <div class="row gap end mt"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Log &amp; propose</button></div>
  </form>`);
  const f = $('#cq');
  f.elements.visibility.onchange = () => {
    f.querySelector('.btn.primary').textContent = f.elements.visibility.value === 'private' ? 'Log privately' : 'Log & propose';
  };
  f.elements.namedItem('qname').focus();
  f.onsubmit = (e) => {
    e.preventDefault();
    const E = (n) => f.elements.namedItem(n);
    const name = E('qname').value.trim(), catId2 = E('cat').value, xp = clampInt(E('xp').value, 1, 100, 1);
    if (!name) return;
    const note = E('note').value.trim();
    closeModal();
    const personal = E('visibility').value === 'private';
    const keep = E('keep').checked;
    const actionId = keep ? uid() : 'custom';
    const visibility = personal ? { private: true } : {
      proposalId: queueProposal({ kind: keep ? 'quest' : 'once', catId: catId2, name, xp, daily: false }),
    };
    if (keep) state.actions.push({ id: actionId, catId: catId2, name, xp, daily: false, ...visibility });
    addLog({ actionId, catId: catId2, name, xp, note, ...visibility });
  };
}

function weeklyReview() {
  const wk = weekKey();
  const cur = state.reviews[wk] || {};
  const prevWeeks = Object.keys(state.reviews).filter((k) => k < wk).sort().reverse();
  const prev = prevWeeks.length ? state.reviews[prevWeeks[0]] : {};
  openModal(`<form id="rv" class="form">
    <div class="mhead"><div><h2>Weekly check-in</h2><div class="muted small">${esc(wk)} · how did each area actually feel?</div></div><button type="button" class="icon-btn" data-act="close" aria-label="Close">${icon("x")}</button></div>
    ${state.categories.map((c) => { const v = cur[c.id] ?? prev[c.id] ?? 5;
      return `<label class="slider">${dot(c, 'sm')}<span class="grow">${esc(c.name)}</span><output>${v}</output>
        <input type="range" min="1" max="10" name="${esc(c.id)}" value="${v}" style="--c:${c.color}"></label>`; }).join('')}
    <div class="row gap end mt"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save</button></div>
  </form>`);
  const f = $('#rv');
  f.oninput = (e) => { if (e.target.type === 'range') e.target.parentElement.querySelector('output').textContent = e.target.value; };
  f.onsubmit = (e) => {
    e.preventDefault();
    state.reviews[wk] = Object.fromEntries(state.categories.map((c) => [c.id, clampInt(f.elements.namedItem(c.id).value, 1, 10, 5)]));
    const low = state.categories.filter((c) => state.reviews[wk][c.id] <= 4).map((c) => c.name);
    closeModal(); showRatings = true; commit();
    toast(low.length ? `Saved. Needs care: ${low.join(', ')}` : 'Check-in saved');
  };
}

function resumeInvite() {
  if (!pendingInvite || !state.profile.onboarded) return false;
  const invite = pendingInvite;
  pendingInvite = null;
  openInvite(invite);
  return true;
}

function onboarding() {
  if (state.profile.onboarded || dialog.open) return;
  if (sync.configured() && navigator.onLine && !state.account) openAccount('signin');
  else guestCharacter();
}

function guestCharacter() {
  openModal(`<form id="ob" class="form auth-form">
    <div class="auth-brand"><img src="icons/icon.svg" alt="" width="32" height="32">LifeForge</div>
    <h2>Name your character</h2>
    <p class="muted small">${state.account ? 'Choose the name on your character sheet.' : 'Your progress is saved on this device.'}</p>
    <label>Character name<input name="pname" required maxlength="40" autocomplete="nickname"></label>
    <button class="btn primary wide">Begin</button>
    ${sync.configured() && !state.account ? '<button type="button" class="auth-link" data-act="account" data-mode="signin">Back to sign in</button>' : ''}
  </form>`);
  $('#ob').onsubmit = (event) => {
    event.preventDefault();
    const name = event.target.elements.pname.value.trim();
    if (!name) return;
    state.profile.name = name; state.profile.onboarded = true;
    closeModal(); tab = 'sheet'; commit();
    if (!resumeInvite()) showTutorial('intro');
  };
}

// ---------- incoming links ----------
function handleHash() {
  const h = location.hash;
  if (!h || h.length < 3) return;
  const inv = parseInvite(h);
  const legacy = !inv && extractCode(h);
  if (!inv && !legacy) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (inv) openInvite(inv);
  else toast('Character cards were replaced by groups. Ask your friend for their group invite link.');
}

// ---------- image helpers ----------
async function toAvatar(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height), size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  cv.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  return cv.toDataURL('image/jpeg', 0.85);
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function castVote(pid, ok, xp) {
  const proposal = remote.proposals.find((p) => p.id === pid);
  if (!state.group || !proposal) return;
  const value = clampInt(xp, 1, 100, 1);
  const current = proposal.votes?.[myUid()];
  if (current?.ok === ok && current.xp === value) return;
  try {
    await sync.vote(state.group.id, pid, proposal.name, ok, value);
    push.nudge();
    toast(ok ? `Approved at +${value} XP` : 'Rejected');
  } catch (e) { toast(e.code === 'permission-denied' ? "You can't vote on that one" : groupError(e)); }
}

// ---------- events ----------
const ACTS = {
  tab: (el) => { tab = el.dataset.tab; logLimit = 40; render(); scrollTo(0, 0); },
  close: closeModal,
  log: (el) => logAction(el.dataset.id, el.dataset.visibility),
  'toggle-daily': (el) => {
    const today = dateKey();
    const ex = state.logs.findLast((l) => l.date === today && l.actionId === el.dataset.id);
    if (ex) removeLog(ex.id, true); else logAction(el.dataset.id);
  },
  'del-log': (el) => { if (confirm('Delete this entry?')) removeLog(el.dataset.id); },
  'note-log': (el) => {
    const l = state.logs.find((x) => x.id === el.dataset.id);
    if (!l) return;
    const n = prompt('Private note (never shared with your group):', l.note || '');
    if (n !== null) { l.note = n.slice(0, 280); commit(); }
  },
  more: () => { logLimit += 60; render(); },
  custom: (el) => customQuest(el.dataset.cat || state.categories[0].id),
  'open-cat': (el) => openCategory(el.dataset.id),
  'edit-cat': (el) => editCategory(el.dataset.id),
  'move-cat': (el) => {
    const i = state.categories.findIndex((c) => c.id === el.dataset.id), j = i + Number(el.dataset.dir);
    if (i < 0 || j < 0 || j >= state.categories.length) return;
    [state.categories[i], state.categories[j]] = [state.categories[j], state.categories[i]];
    commit();
  },
  review: weeklyReview,
  invite: async () => {
    const url = inviteURL();
    if (navigator.share) {
      try { await navigator.share({ title: `Join ${state.group.name}`, text: `Join my group “${state.group.name}” on LifeForge:`, url }); } catch { /* cancelled */ }
    } else copyText(url, 'Invite link copied');
  },
  'copy-invite': () => copyText(inviteURL(), 'Invite link copied'),
  'leave-group': leaveGroup,
  'open-member': (el) => openMember(el.dataset.id),
  'vote-no': (el) => castVote(el.dataset.id, false, remote.proposals.find((p) => p.id === el.dataset.id)?.xp || 1),
  withdraw: async (el) => {
    const p = remote.proposals.find((x) => x.id === el.dataset.id);
    if (!p || !confirm(`Withdraw “${p.name}”? Entries for it won't earn XP.`)) return;
    try {
      await sync.withdraw(state.group.id, p.id);
      state.decisions[p.id] = { status: 'rejected', xp: 0 };
      commit(); toast('Proposal withdrawn');
    } catch (e) { toast(groupError(e)); }
  },
  'share-image': async () => {
    const p = myPayload();
    const blob = await cardPNG(p);
    const file = new File([blob], `${p.n.replace(/\W+/g, '-').toLowerCase() || 'character'}-wheel.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My character wheel' }); return; } catch { /* cancelled */ }
    }
    download(blob, file.name);
  },
  accent: (el) => setAccent(el.dataset.c),
  'rm-avatar': () => { state.profile.avatar = null; commit(); },
  export: () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    download(blob, `lifeforge-backup-${dateKey()}.json`);
  },
  reset: async () => {
    if (state.account) {
      if (!confirm('This signs you out and erases this device. Your account keeps your data.')) return;
      await signOutAccount(false);
      return;
    }
    if (!confirm('Erase your character and every entry from this device?')) return;
    if (prompt('Type ERASE to confirm') !== 'ERASE') return;
    if (state.group) { await sync.leaveGroup(state.group.id).catch(() => {}); stopGroup(); }
    state = normalize({}); tab = 'sheet'; commit(); onboarding();
  },
  'read-activity': () => {
    try { localStorage.setItem(readKey(), JSON.stringify(remote.activity.map((e) => e.id))); }
    catch { toast('Could not save read status on this device.'); }
    render();
  },
  tutorial: (el) => {
    if (el.dataset.step === 'sheet') state.settings.tutorialResult = 'preview';
    showTutorial(el.dataset.step);
  },
  'tutorial-log': logTutorialQuest,
  'tutorial-end': (el) => {
    state.settings.tutorial = el.dataset.result; tab = 'sheet'; closeModal(); commit(); scrollTo(0, 0);
  },
  reminder: openReminder,
  'push-test': (el) => {
    el.disabled = true;
    push.sendTest().then(() => notifStatus('Test sent. It should arrive in a few seconds.'))
      .catch((e) => notifStatus(e.message === 'lost' ? PUSH_ERRORS.lost : 'The test didn’t go through. Try again in a minute.', true))
      .finally(() => { el.disabled = false; });
  },
  'push-off': async () => { await push.disable(); toast('Notifications off for this device'); render(); },
  'skip-reminder': () => { state.settings.reminderChoice = 'skip'; save(); render(); },
  guest: guestCharacter,
  account: (el) => openAccount(el.dataset.mode, dialog.open ? modalBody.querySelector('[name=email]')?.value || '' : state.account?.email || ''),
  'pw-reset': forgotPassword,
  'sign-out': () => signOutAccount(),
  install: async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) { e.preventDefault(); ACTS[el.dataset.act]?.(el, e); }
});

document.addEventListener('change', async (e) => {
  const el = e.target, k = el.dataset.chg;
  if (el.name === 'tutorial-action') { state.settings.tutorialAction = el.value; save(); return; }
  if (!k) return;
  if (k === 'name') { state.profile.name = el.value.trim().slice(0, 40); save(); schedulePublish(); }
  else if (k === 'motto') { state.profile.motto = el.value.trim().slice(0, 80); save(); schedulePublish(); }
  else if (k === 'theme') { state.settings.theme = el.value; commit(); }
  else if (k === 'ratings') { showRatings = el.checked; render(); }
  else if (k === 'accent') { setAccent(el.value); }
  else if (k === 'push-remind' || k === 'push-groups') {
    const key = k === 'push-remind' ? 'remind' : 'groups';
    push.update({ [key]: el.checked }).then(() => notifStatus('Saved.')).catch((e) => { notifStatus(pushError(e), true); render(); });
  }
  else if (k === 'logfilter') { logFilter = el.value; logLimit = 40; render(); }
  else if (k === 'avatar' && el.files[0]) {
    try { state.profile.avatar = await toAvatar(el.files[0]); commit(); } catch { toast("Couldn't read that image"); }
  } else if (k === 'import' && el.files[0]) {
    try {
      const data = JSON.parse(await el.files[0].text());
      if (!Array.isArray(data.categories) || !Array.isArray(data.logs)) throw new Error('shape');
      if (!confirm(`Replace everything here with this backup (${data.logs.length} entries)?`)) return;
      stopGroup();
      state = normalize({ ...data, account: state.account }); commit(); toast('Backup restored');
      if (state.group) startGroup();
      if (state.account) startAccount();
    } catch { toast("That file isn't a LifeForge backup"); }
    el.value = '';
  }
});

document.addEventListener('submit', (e) => {
  const f = e.target, kind = f.dataset.submit;
  if (!kind) return;
  e.preventDefault();
  if (kind === 'create-group') {
    const name = f.elements.namedItem('gname').value.trim();
    if (!name) return;
    f.querySelector('button').disabled = true;
    createGroup(name).finally(() => { if (f.isConnected) f.querySelector('button').disabled = false; });
  } else if (kind === 'join-group') {
    const inv = parseInvite(f.elements.namedItem('invite').value);
    if (!inv) { toast("That doesn't look like a group invite link"); return; }
    openInvite(inv);
  } else if (kind === 'vote') {
    castVote(f.dataset.id, true, f.elements.namedItem('xp').value);
  }
});

// live preview while dragging the custom colour picker (saved on 'change')
document.addEventListener('input', (e) => { if (e.target.dataset.chg === 'accent' && isHex(e.target.value)) applyTheme(e.target.value); });

function setAccent(c) {
  if (!isHex(c)) return;
  state.settings.accent = c.toLowerCase();
  commit();
}

window.addEventListener('hashchange', handleHash);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (tab === 'me') render(); });
window.addEventListener('storage', (e) => { if (e.key && e.key.startsWith('character-wheel')) { state = load(); render(); } });
window.addEventListener('online', () => { flushOutbox(); schedulePublish(0); });

// ---------- service worker ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('A new version is ready', { label: 'Reload', fn: () => { updateAccepted = true; nw.postMessage('skip-waiting'); } });
        }
      });
    });
  }).catch(() => { /* offline support unavailable */ });
  // Reload only for an update the user accepted. The first install also fires
  // controllerchange (clients.claim), and reloading then would drop an incoming invite link.
  // An updated worker took over: reload so this page runs the new code too. Skipped on the very
  // first install (no previous controller) and while a form or invite is in progress.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateAccepted || (hadController && !dialog.open && !pendingInvite)) { updateAccepted = false; location.reload(); }
  });
}

// ---------- boot ----------
{
  const t = new URLSearchParams(location.search).get('tab');
  if (['sheet', 'quests', 'group', 'me'].includes(t)) { tab = t; history.replaceState(null, '', location.pathname + location.hash); }
}
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'open-tab' && ['sheet', 'quests', 'group', 'me'].includes(e.data.tab)) { tab = e.data.tab; closeModal(); render(); scrollTo(0, 0); }
});
push.refresh().catch(() => {});
if (proposeUnverified()) save();
render();
handleHash();
onboarding();
if (state.group) startGroup();
if (state.account) startAccount();
window.addEventListener('online', () => scheduleAccountPush(0));
