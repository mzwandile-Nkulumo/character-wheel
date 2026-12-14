// Push notifications on this device: daily reminder + group alerts, delivered by the LifeForge
// Worker. The choice is per device (kept in localStorage, not synced), the subscription itself
// lives in Firestore at pushSubs/{uid}_{hash} where only this user and the Worker can read it.
import * as sync from './sync.js';
import { PUSH_URL as CONFIG_URL, VAPID_PUBLIC } from './push-config.js';
import { slotOf, nextRun, validTime } from './push-schedule.js';

const KEY = 'lifeforge.push';
const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
// Tests point the app at a local Worker: ?emulator&push=http://127.0.0.1:8787
const PUSH_URL = sync.emulator ? params.get('push') || '' : CONFIG_URL; // tests never reach the live Worker

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const isIOS = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// 'ready' | 'install' (iPhone: add to Home Screen first) | 'unsupported' | 'off' (not set up for this copy)
export function availability() {
  if (!PUSH_URL || !sync.configured()) return 'off';
  const has = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (has) return 'ready';
  return isIOS && !standalone() ? 'install' : 'unsupported';
}

export function prefs() {
  try { return { on: false, remind: true, groups: true, time: '20:00', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { on: false, remind: true, groups: true, time: '20:00' }; }
}
function savePrefs(p) { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* blocked */ } }

const permission = () => ('Notification' in window ? Notification.permission : 'default');
export const blocked = () => permission() === 'denied';

function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function idFor(uid, endpoint) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  const tag = btoa(String.fromCharCode(...h.slice(0, 18))).replace(/\+/g, '-').replace(/\//g, '_');
  return `${uid}_${tag}`;
}

async function subscription(create) {
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing || !create) return existing;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC) });
}

// Write this device's document (create or refresh). `extra` lets the test ping add testAt.
async function publish(p, sub, extra = {}) {
  const { uid } = await sync.connect();
  const json = sub.toJSON();
  const id = await idFor(uid, json.endpoint);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const now = Date.now();
  await sync.savePushSub(id, {
    uid, endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth,
    remind: !!p.remind && validTime(p.time), groups: !!p.groups, time: validTime(p.time) ? p.time : '20:00', tz,
    slot: p.remind && validTime(p.time) ? slotOf(nextRun(p.time, tz, now)) : -1, at: now, ...extra,
  });
  savePrefs({ ...p, on: true, id, uid });
  return { id, endpoint: json.endpoint };
}

// Must be called straight from a tap: iPhone only shows the permission prompt for a user gesture.
export async function enable(choices) {
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') throw new Error(answer === 'denied' ? 'blocked' : 'dismissed');
  const sub = await subscription(true);
  return publish({ ...prefs(), ...choices }, sub);
}

export async function update(choices) {
  const p = { ...prefs(), ...choices };
  if (!p.on) { savePrefs(p); return; }
  const sub = await subscription(false);
  if (!sub || permission() !== 'granted') { savePrefs({ ...p, on: false }); throw new Error('lost'); }
  await publish(p, sub);
}

export async function disable() {
  const p = prefs();
  savePrefs({ ...p, on: false });
  if (p.id) await sync.deletePushSub(p.id).catch(() => {});
  const sub = await subscription(false).catch(() => null);
  await sub?.unsubscribe().catch(() => {});
}

// Before this device signs in as someone else: its document belongs to the identity being left.
export async function forget() {
  const p = prefs();
  if (p.on && p.id) await sync.deletePushSub(p.id).catch(() => {});
}

// On start (and after a sign-in): make sure the server has this device under the current user.
export async function refresh() {
  const p = prefs();
  if (!p.on || availability() !== 'ready') return;
  if (permission() !== 'granted') { savePrefs({ ...p, on: false }); return; }
  const sub = await subscription(false);
  if (!sub) { savePrefs({ ...p, on: false }); return; }
  const { uid } = await sync.connect();
  const id = await idFor(uid, sub.endpoint);
  if (id !== p.id || uid !== p.uid) await publish(p, sub);
}

export async function sendTest() {
  const sub = await subscription(false);
  if (!sub) throw new Error('lost');
  const { id, endpoint } = await publish(prefs(), sub, { testAt: Date.now() });
  const res = await fetch(`${PUSH_URL}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, endpoint }) });
  const r = await res.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.why || 'failed');
}

// After a proposal or vote: ask the Worker to send group alerts now instead of at its next run.
export function nudge() {
  if (!PUSH_URL) return;
  fetch(`${PUSH_URL}/sweep`, { method: 'POST', keepalive: true }).catch(() => {});
}
