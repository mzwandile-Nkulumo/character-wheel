import { SPARE_COLORS } from './defaults.js';
import { load, persist, normalize, uid } from './store.js';
import {
  computeSheet, dateKey, weekKey, addDays, dailyCounts, latestReview, niceMax,
  buildShare, encodeShare, decodeShare, extractCode, rankFor,
  ACCENT_PRESETS, DEFAULT_ACCENT, onAccent, mixHex, isHex,
} from './engine.js';
import { wheelSVG, esc } from './wheel.js';
import { cardPNG } from './card.js';

const VERSION = '1.1.0';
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

// ---------- small helpers ----------
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const bar = (frac, color) =>
  `<div class="bar"><i style="width:${(Math.min(1, Math.max(0, frac)) * 100).toFixed(1)}%${color ? `;background:${color}` : ''}"></i></div>`;
const dot = (c, cls = '') => `<span class="dot ${cls}" style="--c:${c.color}">${esc(c.icon || '')}</span>`;
const fmtDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); };
const ago = (sec) => { const d = Math.floor((Date.now() / 1000 - sec) / 86400); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
const catOf = (id) => state.categories.find((c) => c.id === id);
const sheet = () => computeSheet(state);
const vibrate = (p) => { try { navigator.vibrate?.(p); } catch { /* unsupported */ } };

function commit() {
  if (!persist(state)) toast('Storage is full or blocked. Export a backup from Me → Data.');
  render();
}

// ---------- toast ----------
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="link" id="toast-act">${esc(action.label)}</button>` : ''}`;
  el.classList.add('show');
  if (action) $('#toast-act').onclick = () => { el.classList.remove('show'); action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2600);
}

// ---------- modal ----------
function openModal(html, { refresh = null } = {}) {
  modalRefresh = refresh;
  modalBody.innerHTML = html;
  if (!dialog.open) dialog.showModal();
}
function closeModal() { modalRefresh = null; if (dialog.open) dialog.close(); }
dialog.addEventListener('click', (e) => { if (e.target === dialog) closeModal(); });
dialog.addEventListener('close', () => { modalRefresh = null; if (!state.profile.onboarded) setTimeout(onboarding, 50); });

// ---------- logging ----------
function addLog(entry) {
  const before = sheet();
  const now = new Date();
  const log = { id: uid(), t: now.getTime(), date: dateKey(now), note: '', ...entry };
  state.logs.push(log);
  if (state.logs.length === 1) navigator.storage?.persist?.();
  commit();
  const after = sheet();
  const undo = { label: 'Undo', fn: () => removeLog(log.id, true) };
  const cb = before.cats.find((c) => c.id === log.catId), ca = after.cats.find((c) => c.id === log.catId);
  if (after.overall.level > before.overall.level) { vibrate([40, 60, 90]); levelUp(before, after); }
  else if (ca && cb && ca.level > cb.level) { vibrate([30, 40, 30]); toast(`${ca.icon} ${ca.name} reached Lv ${ca.level}!`, undo); }
  else { vibrate(15); toast(`+${log.xp} XP · ${log.name}`, undo); }
}
function logAction(id, note = '') {
  const a = state.actions.find((x) => x.id === id);
  if (a) addLog({ actionId: a.id, catId: a.catId, name: a.name, xp: a.xp, note });
}
function removeLog(id, silent) {
  state.logs = state.logs.filter((l) => l.id !== id);
  commit();
  if (!silent) toast('Entry removed');
}
function levelUp(before, after) {
  const newRank = after.rank !== before.rank;
  openModal(`<div class="levelup">
    <pre class="ascii" aria-hidden="true">   ╱╲\n  ╱  ╲\n ╱ ▲▲ ╲\n╱______╲</pre>
    <div class="eyebrow">// LEVEL UP</div>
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

// a friend's wheel is drawn in the colour they chose
const friendStroke = (p) => mixHex(p.a || DEFAULT_ACCENT, '#ffffff', 0.3);
const friendFill = (p) => `${p.a || DEFAULT_ACCENT}47`;

function render() {
  applyTheme();
  const S = sheet();
  $('#top-meta').innerHTML = state.profile.onboarded
    ? `<span class="chip">LV ${S.overall.level}</span>${S.streak ? `<span class="chip warn">▲ ${S.streak}</span>` : ''}` : '';
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  view.innerHTML = ({ sheet: viewSheet, quests: viewQuests, party: viewParty, me: viewMe })[tab](S);
  if (dialog.open && modalRefresh) modalRefresh();
}

function heroHTML(S) {
  const P = state.profile;
  const av = P.avatar ? `<img class="avatar" src="${esc(P.avatar)}" alt="">` : `<div class="avatar glyph">${esc((P.name || '?')[0].toUpperCase())}</div>`;
  return `<section class="card hero">${av}<div class="hero-info">
    <div class="row between"><div class="lv">LV ${S.overall.level}</div><div class="muted">${S.totalXP} XP</div></div>
    <div class="name">${esc((P.name || 'Player').toUpperCase())}</div>
    <div class="sub"><span class="accent">${esc(S.rank)}</span> · ${esc(S.className)}${S.streak ? ` · <span class="warn">▲ ${S.streak}-day streak</span>` : ''}</div>
    <div class="row gap mt">${bar(S.overall.frac)}<span class="muted small nowrap">${S.overall.into}/${S.overall.need}</span></div>
    ${P.motto ? `<div class="motto">“${esc(P.motto)}”</div>` : ''}
  </div></section>`;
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
  return `<button class="qbtn" data-act="log" data-id="${esc(a.id)}" style="--c:${c.color}"><span>${esc(a.name)}</span><b>+${a.xp}</b></button>`;
}

function logRow(l) {
  const c = catOf(l.catId) || { color: '#888', icon: '?' };
  const time = new Date(l.t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `<li class="logrow">${dot(c, 'sm')}<div class="grow"><div>${esc(l.name)}</div>${l.note ? `<div class="muted small">${esc(l.note)}</div>` : ''}</div>
    <span class="muted small">${time}</span><b class="accent">+${l.xp}</b>
    <button class="icon-btn" data-act="note-log" data-id="${esc(l.id)}" aria-label="Edit note">✎</button>
    <button class="icon-btn" data-act="del-log" data-id="${esc(l.id)}" aria-label="Delete entry">✕</button></li>`;
}

function viewQuests(S) {
  const today = dateKey();
  const doneToday = new Set(state.logs.filter((l) => l.date === today).map((l) => l.actionId));
  const daily = state.actions.filter((a) => a.daily);
  const todayXP = state.logs.filter((l) => l.date === today).reduce((a, l) => a + l.xp, 0);
  const logs = state.logs.filter((l) => logFilter === 'all' || l.catId === logFilter).slice().reverse();
  const shown = logs.slice(0, logLimit);
  let lastDate = '', book = '';
  for (const l of shown) {
    if (l.date !== lastDate) { book += `${lastDate ? '</ul>' : ''}<div class="daylbl">${fmtDay(l.date)}</div><ul class="logs">`; lastDate = l.date; }
    book += logRow(l);
  }
  if (shown.length) book += '</ul>';

  return `<section class="card">
    <div class="row between"><h2>Today</h2><span class="accent">+${todayXP} XP</span></div>
    <p class="muted small">${fmtDay(today)} · ${daily.filter((a) => doneToday.has(a.id)).length}/${daily.length} daily habits${S.streak ? ` · ▲ ${S.streak}-day streak` : ''}</p>
    <div class="chips">${daily.map((a) => { const c = catOf(a.catId); const on = doneToday.has(a.id);
      return `<button class="hchip ${on ? 'on' : ''}" data-act="toggle-daily" data-id="${esc(a.id)}" style="--c:${c.color}" aria-pressed="${on}">
        <span class="box">${on ? '■' : '□'}</span>${esc(a.name)} <small>+${a.xp}</small></button>`; }).join('') || '<p class="muted">No daily habits yet. Mark a quest as “daily” in Me → Categories.</p>'}</div>
  </section>
  <section class="card">
    <div class="row between"><h2>Quests</h2><button class="btn ghost sm" data-act="custom">+ Custom</button></div>
    ${S.cats.map((c) => { const acts = state.actions.filter((a) => a.catId === c.id && !a.daily);
      return `<div class="qcat"><button class="qhead" data-act="open-cat" data-id="${esc(c.id)}">${dot(c, 'sm')}<b>${esc(c.name)}</b><span class="muted small">Lv ${c.level} · ${c.into}/${c.need}</span></button>
      <div class="qgrid">${acts.map((a) => qbtn(a, c)).join('')}<button class="qbtn add" data-act="custom" data-cat="${esc(c.id)}" style="--c:${c.color}">+ other</button></div></div>`; }).join('')}
  </section>
  <section class="card">
    <div class="row between"><h2>Log book</h2>
      <select data-chg="logfilter" aria-label="Filter by area"><option value="all">All areas</option>${state.categories.map((c) => `<option value="${esc(c.id)}" ${logFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    ${book || '<p class="muted">Nothing logged yet. Tap a quest above to earn your first XP.</p>'}
    ${logs.length > logLimit ? '<button class="btn ghost" data-act="more">Show more</button>' : ''}
  </section>`;
}

// ----- party / sharing -----
function myPayload(S = sheet()) { return buildShare(state, S, { includeRatings: state.settings.shareRatings }); }
function shareURL(p = myPayload()) { return `${location.origin}${location.pathname}#c=${encodeShare(p)}`; }

function friendCard(p, { self = false, compact = false } = {}) {
  const max = niceMax(Math.max(...p.c.map((c) => c[3])));
  const series = [{ values: p.c.map((c) => c[3] / max), stroke: friendStroke(p), fill: friendFill(p), dots: true }];
  if (p.w) series.push({ values: p.w.map((v) => (v || 0) / 10), stroke: 'var(--warn)', dashed: true, width: 1.5 });
  return `<div class="fcard ${compact ? 'compact' : ''}">
    <div class="fwheel">${wheelSVG({ axes: p.c.map(([n, color, , v]) => ({ label: n, sub: `Lv ${Math.floor(v)}`, color })), series, labels: !compact })}</div>
    <div class="finfo">
      <div class="row between"><b class="fname">${esc(p.n)}</b><span class="lv sm">LV ${p.l}</span></div>
      <div class="accent small">${esc(p.r || rankFor(p.l))} · ${esc(p.k)}</div>
      <div class="muted small">${p.x} XP${p.s ? ` · ▲ ${p.s}-day streak` : ''} · ${self ? 'live preview' : `updated ${ago(p.t)}`}</div>
      ${p.m && !compact ? `<div class="motto">“${esc(p.m)}”</div>` : ''}
    </div></div>`;
}

function viewParty(S) {
  const p = myPayload(S);
  const party = state.party.slice().sort((a, b) => b.p.l - a.p.l);
  return `<section class="card">
    <h2>Your card</h2>
    <p class="muted small">This is <b>exactly</b> what friends see: levels, rank, class and streak. Your quests, notes and history never leave this device.</p>
    ${friendCard(p, { self: true })}
    <label class="chk mt"><input type="checkbox" data-chg="share-ratings" ${state.settings.shareRatings ? 'checked' : ''}> include my weekly self-ratings</label>
    <div class="row gap wrap mt">
      <button class="btn primary" data-act="share-link">Share link</button>
      <button class="btn ghost" data-act="copy-link">Copy link</button>
      <button class="btn ghost" data-act="share-image">Image card</button>
    </div>
    <p class="muted small mt">Links are snapshots. Share again after you level up so your party sees the new wheel.</p>
  </section>
  <section class="card">
    <h2>Add a friend</h2>
    <form class="row gap" data-submit="add-friend"><input name="code" placeholder="Paste their link" aria-label="Friend's share link" class="grow" autocomplete="off"><button class="btn primary">Add</button></form>
    <p class="muted small mt">Opening a friend's link in this app adds them too.</p>
  </section>
  <section class="card">
    <div class="row between"><h2>Party</h2><span class="muted small">${party.length} member${party.length === 1 ? '' : 's'}</span></div>
    ${party.length ? `<div class="party">${party.map((f) => `<button class="pmember" data-act="open-friend" data-id="${esc(f.id)}">${friendCard(f.p, { compact: true })}</button>`).join('')}</div>`
      : '<p class="muted">No one here yet. Send your link to a friend and ask for theirs.</p>'}
  </section>`;
}

function openFriend(id) {
  const f = state.party.find((x) => x.id === id);
  if (!f) return;
  const S = sheet(), p = f.p;
  const mine = new Map(S.cats.map((c) => [c.name.toLowerCase(), c]));
  const shared = p.c.filter((c) => mine.has(c[0].toLowerCase())).length;
  const max = niceMax(Math.max(...p.c.map((c) => c[3]), ...S.cats.map((c) => c.value)));
  const series = [{ values: p.c.map((c) => c[3] / max), stroke: friendStroke(p), fill: friendFill(p), dots: true }];
  if (shared >= 3) series.push({ values: p.c.map((c) => (mine.get(c[0].toLowerCase())?.value || 0) / max), stroke: 'var(--accent-hi)', dashed: true, width: 1.8 });
  openModal(`<div class="mhead"><div><h2>${esc(p.n)}</h2><div class="accent small">${esc(p.r)} · ${esc(p.k)} · LV ${p.l}</div></div><button class="icon-btn" data-act="close" aria-label="Close">✕</button></div>
    <div class="wheel">${wheelSVG({ axes: p.c.map(([n, color, , v]) => ({ label: n, sub: `Lv ${Math.floor(v)}`, color })), series })}</div>
    ${shared >= 3 ? `<div class="legend muted small"><span><i class="ln" style="border-color:${friendStroke(p)}"></i>${esc(p.n)}</span><span><i class="ln dash" style="border-color:var(--accent-hi)"></i>you</span></div>` : ''}
    <table class="cmp"><thead><tr><th>Area</th><th>${esc(p.n)}</th><th>You</th></tr></thead><tbody>
    ${p.c.map(([n, color, , v]) => { const m = mine.get(n.toLowerCase()); return `<tr><td><span class="dot sm" style="--c:${color}"></span>${esc(n)}</td><td>Lv ${Math.floor(v)}</td><td>${m ? `Lv ${m.level}` : '—'}</td></tr>`; }).join('')}
    </tbody></table>
    ${p.m ? `<div class="motto">“${esc(p.m)}”</div>` : ''}
    <p class="muted small">${p.x} XP · ${p.s ? `▲ ${p.s}-day streak · ` : ''}card from ${ago(p.t)}</p>
    <div class="row gap end"><button class="btn danger" data-act="remove-friend" data-id="${esc(id)}">Remove</button><button class="btn ghost" data-act="close">Close</button></div>`);
}

function addFriend(p) {
  if (p.id === state.profile.id) { toast("That's your own card"); return false; }
  const ex = state.party.find((f) => f.id === p.id);
  if (ex) {
    if (p.t < ex.p.t) { toast(`You already have a newer card from ${p.n}`); return false; }
    ex.p = p; ex.updated = Date.now();
    commit(); toast(`${p.n}'s card updated`);
  } else {
    state.party.push({ id: p.id, p, added: Date.now() });
    commit(); toast(`${p.n} joined your party`);
  }
  return true;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); }
  catch { prompt('Copy your link:', text); }
}

// ----- me / settings -----
function viewMe() {
  const P = state.profile;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches;
  return `<section class="card">
    <h2>Profile</h2>
    <div class="row gap">
      ${P.avatar ? `<img class="avatar sm" src="${esc(P.avatar)}" alt="">` : `<div class="avatar sm glyph">${esc((P.name || '?')[0].toUpperCase())}</div>`}
      <div class="grow">
        <label class="btn ghost sm">Change portrait<input type="file" accept="image/*" data-chg="avatar" hidden></label>
        ${P.avatar ? '<button class="btn ghost sm" data-act="rm-avatar">Remove</button>' : ''}
        <p class="muted small">Your portrait stays on this device. It's not in your share card.</p>
      </div>
    </div>
    <label>Name<input data-chg="name" maxlength="40" value="${esc(P.name)}"></label>
    <label>Motto <small class="muted">(shown on your card)</small><input data-chg="motto" maxlength="80" value="${esc(P.motto)}" placeholder="e.g. Fear is your ego"></label>
    <label>Theme<select data-chg="theme">${['dark', 'light', 'auto'].map((t) => `<option ${state.settings.theme === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Accent colour <small class="muted">(also colours your wheel on friends' screens)</small></label>
    <div class="swatches" role="radiogroup" aria-label="Accent colour">
      ${ACCENT_PRESETS.map(([n, c]) => `<button class="swatch ${state.settings.accent === c ? 'on' : ''}" data-act="accent" data-c="${c}" style="--sw:${c}" role="radio" aria-checked="${state.settings.accent === c}" title="${n}" aria-label="${n}"></button>`).join('')}
      <label class="swatch custom ${ACCENT_PRESETS.some(([, c]) => c === state.settings.accent) ? '' : 'on'}" style="--sw:${esc(state.settings.accent)}" title="Custom colour">
        <span aria-hidden="true">+</span><input type="color" data-chg="accent" value="${esc(state.settings.accent)}" aria-label="Custom accent colour"></label>
    </div>
  </section>
  <section class="card">
    <div class="row between"><h2>Categories</h2><button class="btn ghost sm" data-act="edit-cat" ${state.categories.length >= 12 ? 'disabled' : ''}>+ New</button></div>
    <p class="muted small">Each category is one spoke of your wheel with its own quests and level. You need 3–12.</p>
    <ul class="catlist">${state.categories.map((c, i) => `<li>${dot(c, 'sm')}<div class="grow"><b>${esc(c.name)}</b><div class="muted small">${esc(c.archetype || '—')} · ${state.actions.filter((a) => a.catId === c.id).length} quests</div></div>
      <button class="icon-btn" data-act="move-cat" data-id="${esc(c.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
      <button class="icon-btn" data-act="move-cat" data-id="${esc(c.id)}" data-dir="1" ${i === state.categories.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
      <button class="btn ghost sm" data-act="edit-cat" data-id="${esc(c.id)}">Edit</button></li>`).join('')}</ul>
  </section>
  <section class="card">
    <h2>Data</h2>
    <p class="muted small">Everything is stored only in this browser (${state.logs.length} entries). Export a backup now and then. It's also how you move to a new phone.</p>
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
    <p class="muted small">Ranks: ${['Novice 1', 'Initiate 3', 'Apprentice 5', 'Journeyman 8', 'Adept 12', 'Expert 17', 'Veteran 23', 'Master 30', 'Grandmaster 40', 'Legend 50'].join(' · ')}</p>
    <p class="faint small">Character Wheel v${VERSION}</p>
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
      <div class="mhead"><h2>${isNew ? 'New category' : 'Edit category'}</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">✕</button></div>
      <label>Name<input name="cname" required maxlength="24" value="${esc(cat.name)}"></label>
      <div class="row gap">
        <label class="grow">Archetype<input name="arch" maxlength="20" value="${esc(cat.archetype)}" placeholder="e.g. Scholar"></label>
        <label class="w-sm">Glyph<input name="icon" maxlength="2" value="${esc(cat.icon)}"></label>
        <label class="w-sm">Colour<input type="color" name="color" value="${esc(cat.color)}"></label>
      </div>
      <h3>Quests</h3>
      <p class="muted small">XP per completion (1–100). <b>Daily</b> quests show in Today and count toward your streak.</p>
      <div class="acts">${acts.map((a, i) => `<div class="act-row" data-i="${i}">
        <input name="an" maxlength="40" value="${esc(a.name)}" placeholder="Quest name" aria-label="Quest name">
        <input name="ax" type="number" min="1" max="100" value="${a.xp}" aria-label="XP">
        <label class="chk small"><input type="checkbox" name="ad" ${a.daily ? 'checked' : ''}>daily</label>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove quest">✕</button></div>`).join('')}</div>
      <button type="button" class="btn ghost sm" id="addact">+ Add quest</button>
      <div class="row gap end mt">${isNew ? '' : '<button type="button" class="btn danger" id="delcat">Delete</button><span class="grow"></span>'}
        <button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Save</button></div>
    </form>`);
    const f = $('#catform');
    const sync = () => {
      cat.name = f.elements.namedItem('cname').value.trim();
      cat.archetype = f.elements.namedItem('arch').value.trim();
      cat.icon = Array.from(f.elements.namedItem('icon').value.trim()).slice(0, 2).join('');
      cat.color = f.elements.namedItem('color').value;
      acts = [...f.querySelectorAll('.act-row')].map((row) => ({
        ...acts[+row.dataset.i],
        name: row.querySelector('[name=an]').value.trim(),
        xp: clampInt(row.querySelector('[name=ax]').value, 1, 100, 1),
        daily: row.querySelector('[name=ad]').checked,
      }));
    };
    $('#addact').onclick = () => { sync(); acts.push({ id: uid(), catId: cat.id, name: '', xp: 3, daily: false }); draw(); f.ownerDocument.querySelector('.act-row:last-child [name=an]')?.focus(); };
    f.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { sync(); acts.splice(+b.dataset.rm, 1); draw(); }; });
    $('#delcat')?.addEventListener('click', () => {
      if (state.categories.length <= 3) { toast('Keep at least 3 categories for the wheel'); return; }
      const n = state.logs.filter((l) => l.catId === id).length;
      if (!confirm(`Delete “${orig.name}”, its quests and ${n} logged entr${n === 1 ? 'y' : 'ies'}? This can't be undone.`)) return;
      state.categories = state.categories.filter((c) => c.id !== id);
      state.actions = state.actions.filter((a) => a.catId !== id);
      state.logs = state.logs.filter((l) => l.catId !== id);
      closeModal(); commit(); toast('Category deleted');
    });
    f.onsubmit = (e) => {
      e.preventDefault(); sync();
      if (!cat.name) { toast('Give the category a name'); return; }
      if (state.categories.some((c) => c.id !== cat.id && c.name.toLowerCase() === cat.name.toLowerCase())) { toast('You already have a category with that name'); return; }
      const clean = acts.filter((a) => a.name).map((a) => ({ ...a, catId: cat.id }));
      if (isNew) state.categories.push(cat);
      else state.categories = state.categories.map((c) => (c.id === cat.id ? cat : c));
      state.actions = state.actions.filter((a) => a.catId !== cat.id).concat(clean);
      // keep past log names in sync with renamed quests
      for (const l of state.logs) { const a = clean.find((x) => x.id === l.actionId); if (a) l.name = a.name; }
      closeModal(); commit(); toast(isNew ? `${cat.name} added to your wheel` : 'Saved');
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
    <div class="mhead"><h2>Custom quest</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">✕</button></div>
    <label>Area<select name="cat">${state.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === catId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label>What did you do?<input name="qname" required maxlength="40" placeholder="e.g. Fixed my bike"></label>
    <div class="row gap"><label class="w-sm">XP<input name="xp" type="number" min="1" max="100" value="3"></label>
      <label class="grow">Note <small class="muted">(private)</small><input name="note" maxlength="280"></label></div>
    <label class="chk"><input type="checkbox" name="keep"> save as a reusable quest</label>
    <div class="row gap end mt"><button type="button" class="btn ghost" data-act="close">Cancel</button><button class="btn primary">Log it</button></div>
  </form>`);
  const f = $('#cq');
  f.elements.namedItem('qname').focus();
  f.onsubmit = (e) => {
    e.preventDefault();
    const E = (n) => f.elements.namedItem(n);
    const name = E('qname').value.trim(), cat = E('cat').value, xp = clampInt(E('xp').value, 1, 100, 1);
    if (!name) return;
    let actionId = 'custom';
    if (E('keep').checked) { actionId = uid(); state.actions.push({ id: actionId, catId: cat, name, xp, daily: false }); }
    closeModal();
    addLog({ actionId, catId: cat, name, xp, note: E('note').value.trim() });
  };
}

function weeklyReview() {
  const wk = weekKey();
  const cur = state.reviews[wk] || {};
  const prevWeeks = Object.keys(state.reviews).filter((k) => k < wk).sort().reverse();
  const prev = prevWeeks.length ? state.reviews[prevWeeks[0]] : {};
  openModal(`<form id="rv" class="form">
    <div class="mhead"><div><h2>Weekly check-in</h2><div class="muted small">${esc(wk)} · how did each area actually feel?</div></div><button type="button" class="icon-btn" data-act="close" aria-label="Close">✕</button></div>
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

function onboarding() {
  if (state.profile.onboarded || dialog.open) return;
  openModal(`<form id="ob" class="form onboard">
    <pre class="ascii" aria-hidden="true">  .-""-.\n /  ◇   \\\n|  ◇ ◇  |\n \\  ◇   /\n  '-..-'</pre>
    <div class="eyebrow">// NEW CHARACTER</div>
    <h2>Turn your life into a character sheet</h2>
    <p class="muted">Log quests, earn XP and level up the 8 areas of your wheel: Faith, Studies, Building, Relationships, Health, Money, Creativity and Rest. You can rename or replace any of them later.</p>
    <p class="muted small">🔒 What you log stays on this device. Friends you share with only see your wheel and levels.</p>
    <label>Character name<input name="pname" required maxlength="40" autocomplete="nickname"></label>
    <button class="btn primary wide">Begin</button>
  </form>`);
  const f = $('#ob');
  f.onsubmit = (e) => {
    e.preventDefault();
    const n = f.elements.namedItem('pname').value.trim();
    if (!n) return;
    state.profile.name = n; state.profile.onboarded = true;
    closeModal(); commit(); toast(`Welcome, ${n}. Tap a daily habit to earn your first XP.`);
    tab = 'quests'; render();
  };
}

// ---------- incoming share links ----------
function handleHash() {
  const code = extractCode(location.hash);
  if (!code) return;
  history.replaceState(null, '', location.pathname + location.search);
  const p = decodeShare(code);
  if (!p) { toast('That character link looks broken'); return; }
  if (p.id === state.profile.id) { toast("That's your own card"); return; }
  const known = state.party.some((f) => f.id === p.id);
  openModal(`<div class="mhead"><div><div class="eyebrow">// ${known ? 'UPDATED CARD' : 'A FRIEND SHARED THEIR CHARACTER'}</div></div><button class="icon-btn" data-act="close" aria-label="Close">✕</button></div>
    ${friendCard(p)}
    <div class="row gap end mt"><button class="btn ghost" data-act="close">Not now</button><button class="btn primary" id="join">${known ? 'Update card' : 'Add to party'}</button></div>`);
  $('#join').onclick = () => { closeModal(); addFriend(p); tab = 'party'; render(); };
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

// ---------- events ----------
const ACTS = {
  tab: (el) => { tab = el.dataset.tab; logLimit = 40; render(); scrollTo(0, 0); },
  close: closeModal,
  log: (el) => logAction(el.dataset.id),
  'toggle-daily': (el) => {
    const today = dateKey();
    const ex = state.logs.findLast((l) => l.date === today && l.actionId === el.dataset.id);
    if (ex) removeLog(ex.id, true); else logAction(el.dataset.id);
  },
  'del-log': (el) => { if (confirm('Delete this entry?')) removeLog(el.dataset.id); },
  'note-log': (el) => {
    const l = state.logs.find((x) => x.id === el.dataset.id);
    if (!l) return;
    const n = prompt('Private note for this entry:', l.note || '');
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
  'share-link': async () => {
    const S = sheet(), url = shareURL(myPayload(S));
    if (navigator.share) {
      try { await navigator.share({ title: `${state.profile.name}'s character`, text: `${state.profile.name}: LV ${S.overall.level} ${S.rank}. Here's my character wheel:`, url }); } catch { /* cancelled */ }
    } else copyText(url);
  },
  'copy-link': () => copyText(shareURL()),
  'share-image': async () => {
    const p = myPayload();
    const blob = await cardPNG(p);
    const file = new File([blob], `${p.n.replace(/\W+/g, '-').toLowerCase() || 'character'}-wheel.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My character wheel', text: shareURL(p) }); return; } catch { /* cancelled */ }
    }
    download(blob, file.name);
  },
  'open-friend': (el) => openFriend(el.dataset.id),
  'remove-friend': (el) => {
    const f = state.party.find((x) => x.id === el.dataset.id);
    if (f && confirm(`Remove ${f.p.n} from your party?`)) { state.party = state.party.filter((x) => x !== f); closeModal(); commit(); }
  },
  accent: (el) => setAccent(el.dataset.c),
  'rm-avatar': () => { state.profile.avatar = null; commit(); },
  export: () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    download(blob, `character-wheel-backup-${dateKey()}.json`);
  },
  reset: () => {
    if (!confirm('Erase your character, every entry and your party from this device?')) return;
    if (prompt('Type ERASE to confirm') !== 'ERASE') return;
    state = normalize({}); tab = 'sheet'; commit(); onboarding();
  },
  install: async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) { e.preventDefault(); ACTS[el.dataset.act]?.(el, e); }
});

document.addEventListener('change', async (e) => {
  const el = e.target, k = el.dataset.chg;
  if (!k) return;
  if (k === 'name') { state.profile.name = el.value.trim().slice(0, 40); persist(state); }
  else if (k === 'motto') { state.profile.motto = el.value.trim().slice(0, 80); persist(state); }
  else if (k === 'theme') { state.settings.theme = el.value; commit(); }
  else if (k === 'ratings') { showRatings = el.checked; render(); }
  else if (k === 'accent') { setAccent(el.value); }
  else if (k === 'share-ratings') { state.settings.shareRatings = el.checked; commit(); }
  else if (k === 'logfilter') { logFilter = el.value; logLimit = 40; render(); }
  else if (k === 'avatar' && el.files[0]) {
    try { state.profile.avatar = await toAvatar(el.files[0]); commit(); } catch { toast("Couldn't read that image"); }
  } else if (k === 'import' && el.files[0]) {
    try {
      const data = JSON.parse(await el.files[0].text());
      if (!Array.isArray(data.categories) || !Array.isArray(data.logs)) throw new Error('shape');
      if (!confirm(`Replace everything here with this backup (${data.logs.length} entries)?`)) return;
      state = normalize(data); commit(); toast('Backup restored');
    } catch { toast("That file isn't a Character Wheel backup"); }
    el.value = '';
  }
});

document.addEventListener('submit', (e) => {
  if (e.target.dataset.submit !== 'add-friend') return;
  e.preventDefault();
  const input = e.target.elements.namedItem('code');
  const code = extractCode(input.value);
  const p = code && decodeShare(code);
  if (!p) { toast("That doesn't look like a character link"); return; }
  if (addFriend(p)) input.value = '';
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
  // controllerchange (clients.claim), and reloading then would drop an incoming share link.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updateAccepted) { updateAccepted = false; location.reload(); } });
}

// ---------- boot ----------
render();
handleHash();
onboarding();
