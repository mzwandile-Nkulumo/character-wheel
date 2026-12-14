// Group sync over Firebase (anonymous auth + Firestore with offline cache).
// The SDK is loaded lazily, so the app works fully offline/solo without it.
import { firebaseConfig } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
// ?emulator runs against the local Firebase emulators (used by the test suite).
export const emulator = typeof location !== 'undefined' && new URLSearchParams(location.search).has('emulator');
export const configured = () => !!(firebaseConfig || emulator);

let fb = null;
let connecting = null;

export function connect() {
  if (fb) return Promise.resolve(fb);
  if (!configured()) return Promise.reject(new Error('not-configured'));
  connecting ??= (async () => {
    const [appMod, A, F] = await Promise.all([
      import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js'),
    ]);
    const app = appMod.initializeApp(emulator ? { apiKey: 'demo-key', projectId: 'demo-character-wheel', appId: 'demo-app' } : firebaseConfig);
    const auth = A.getAuth(app);
    let db;
    try {
      db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch {
      db = F.getFirestore(app);
    }
    if (emulator) {
      A.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }
    await auth.authStateReady();
    const user = auth.currentUser || (await A.signInAnonymously(auth)).user;
    fb = { app, auth, db, F, A, appMod, uid: user.uid };
    return fb;
  })().catch((e) => { connecting = null; throw e; });
  return connecting;
}

export const uidNow = () => fb?.auth.currentUser?.uid ?? fb?.uid ?? null;
const appConfig = () => (emulator ? { apiKey: 'demo-key', projectId: 'demo-character-wheel', appId: 'demo-app' } : firebaseConfig);

const secret = () => {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// Server writes that should finish before we continue (create/join). Rejects on timeout
// so the UI can tell an offline user instead of hanging.
const withTimeout = (p, ms = 12000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export async function createGroup(name, member) {
  const { db, F, uid } = await connect();
  const id = F.doc(F.collection(db, 'groups')).id;
  const s = secret();
  await withTimeout(F.setDoc(F.doc(db, 'groups', id), { name, secret: s, createdBy: uid, createdAt: Date.now() }));
  await withTimeout(F.setDoc(F.doc(db, 'groups', id, 'members', uid), { ...member, secret: s, joinedAt: Date.now(), updatedAt: Date.now() }));
  return { id, secret: s, name };
}

export async function joinGroup(id, s, member) {
  const { db, F, uid } = await connect();
  await withTimeout(F.setDoc(F.doc(db, 'groups', id, 'members', uid), { ...member, secret: s, joinedAt: Date.now(), updatedAt: Date.now() }));
  const g = await withTimeout(F.getDoc(F.doc(db, 'groups', id)));
  return { id, secret: s, name: g.data()?.name || 'Group' };
}

export async function leaveGroup(id) {
  const { db, F, uid } = await connect();
  await withTimeout(F.deleteDoc(F.doc(db, 'groups', id, 'members', uid)));
}

// Live listeners. Logs: the last 30 days, which is what the group feed shows.
export async function watchGroup(id, { onGroup, onMembers, onProposals, onLogs, onActivity, onError }) {
  const { db, F } = await connect();
  const since = Date.now() - 30 * 864e5;
  const col = (n) => F.collection(db, 'groups', id, n);
  const all = (s) => s.docs.map((d) => ({ id: d.id, ...d.data() }));
  const uns = [
    F.onSnapshot(F.doc(db, 'groups', id), (s) => onGroup(s.data() || null), onError),
    F.onSnapshot(col('members'), (s) => onMembers(all(s)), onError),
    F.onSnapshot(F.query(col('proposals'), F.orderBy('createdAt', 'desc'), F.limit(300)), (s) => onProposals(all(s)), onError),
    F.onSnapshot(F.query(col('activity'), F.orderBy('at', 'desc'), F.limit(60)), (snapshot) => {
      onActivity(all(snapshot));
    }, onError),
    F.onSnapshot(F.query(col('logs'), F.where('t', '>=', since), F.orderBy('t', 'desc'), F.limit(400)), (s) => onLogs(all(s)), onError),
  ];
  return () => uns.forEach((u) => u());
}

// Fire-and-forget writes: Firestore queues them offline and syncs later.
const quiet = (p) => p.catch((e) => console.warn('[sync]', e.code || e.message));

export async function publishMember(id, data) {
  const { db, F, uid } = await connect();
  return quiet(F.setDoc(F.doc(db, 'groups', id, 'members', uid), { ...data, updatedAt: Date.now() }, { merge: true }));
}

export async function pushLog(id, l) {
  if (l.private) return;
  const { db, F, uid } = await connect();
  return quiet(F.setDoc(F.doc(db, 'groups', id, 'logs', l.id), {
    uid, actionId: l.actionId, catId: l.catId, catName: l.catName, name: l.name, xp: l.xp, date: l.date, t: l.t,
    proposalId: l.proposalId || null,
  }));
}

export async function removeLog(id, logId) {
  const { db, F } = await connect();
  return quiet(F.deleteDoc(F.doc(db, 'groups', id, 'logs', logId)));
}

export async function propose(id, pid, p) {
  const { db, F, uid } = await connect();
  const batch = F.writeBatch(db);
  batch.set(F.doc(db, 'groups', id, 'proposals', pid), { ...p, by: uid, votes: {}, createdAt: p.createdAt || Date.now() });
  batch.set(F.doc(F.collection(db, 'groups', id, 'activity')), { kind: 'proposal', actor: uid, pid, name: p.name, at: F.serverTimestamp() });
  return batch.commit();
}

export async function vote(id, pid, name, ok, xp) {
  const { db, F, uid } = await connect();
  const batch = F.writeBatch(db);
  batch.update(F.doc(db, 'groups', id, 'proposals', pid), { [`votes.${uid}`]: { ok, xp } });
  batch.set(F.doc(F.collection(db, 'groups', id, 'activity')), { kind: 'vote', actor: uid, pid, name, at: F.serverTimestamp() });
  return batch.commit();
}

export async function setVoters(id, pid, voters) {
  const { db, F } = await connect();
  return quiet(F.updateDoc(F.doc(db, 'groups', id, 'proposals', pid), { voters }));
}

export async function withdraw(id, pid) {
  const { db, F } = await connect();
  return F.deleteDoc(F.doc(db, 'groups', id, 'proposals', pid));
}

// ---------- accounts (email + password) ----------
// Creating an account upgrades the current anonymous identity, so the uid (and with it
// group membership and votes) is kept. Personal data lives under users/{uid}, which only
// that signed-in account can read or write.

export async function authUser() {
  const { auth } = await connect();
  const u = auth.currentUser;
  return u ? { uid: u.uid, email: u.email, anon: u.isAnonymous } : null;
}

export async function createAccount(email, password) {
  const { auth, A } = await connect();
  const r = await A.linkWithCredential(auth.currentUser, A.EmailAuthProvider.credential(email, password));
  fb.uid = r.user.uid;
  return { uid: r.user.uid, email: r.user.email };
}

// Check a password without switching identity (a throwaway in-memory auth instance), so the
// app can tidy up the old anonymous identity only once it knows the sign-in will succeed.
export async function verifyCredentials(email, password) {
  const { A, appMod } = await connect();
  const probe = appMod.initializeApp(appConfig(), 'probe-' + Date.now());
  try {
    const pa = A.initializeAuth(probe, { persistence: A.inMemoryPersistence });
    if (emulator) A.connectAuthEmulator(pa, 'http://127.0.0.1:9099', { disableWarnings: true });
    await A.signInWithEmailAndPassword(pa, email, password);
  } finally {
    await appMod.deleteApp(probe).catch(() => {});
  }
}

export async function signIn(email, password) {
  const { auth, A } = await connect();
  const r = await A.signInWithEmailAndPassword(auth, email, password);
  fb.uid = r.user.uid;
  return { uid: r.user.uid, email: r.user.email };
}

// Resolves true when every queued write reached the server (false on timeout / offline).
export async function flushWrites(ms = 8000) {
  const { db, F } = await connect();
  return withTimeout(F.waitForPendingWrites(db), ms).then(() => true, () => false);
}

// Signs out and wipes this device's Firestore cache (it holds the account's data).
// The caller reloads the page afterwards; the next connect() starts a fresh anonymous session.
export async function signOutAccount() {
  const { auth, A, db, F } = await connect();
  await A.signOut(auth);
  await F.terminate(db).catch(() => {});
  await F.clearIndexedDbPersistence(db).catch(() => {});
  fb = null;
  connecting = null;
}

export async function resetPassword(email) {
  const { auth, A } = await connect();
  await A.sendPasswordResetEmail(auth, email);
}

const toMs = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0);

// One-off full download (used when signing in on a device).
export async function pullAccount(uid) {
  const { db, F } = await connect();
  const [m, q] = await Promise.all([
    withTimeout(F.getDoc(F.doc(db, 'users', uid)), 20000),
    withTimeout(F.getDocs(F.collection(db, 'users', uid, 'logs')), 30000),
  ]);
  let lastSu = 0;
  const logs = [], ats = {};
  for (const d of q.docs) {
    const x = d.data();
    lastSu = Math.max(lastSu, toMs(x.su));
    ats[d.id] = x.at || 0;
    if (x.del && !x.personal) continue;
    try { logs.push(JSON.parse(x.personal || x.d)); } catch { /* skip corrupt entry */ }
  }
  const md = m.data();
  return { meta: md?.m || null, metaAt: md?.at || 0, logs, ats, lastSu: Math.max(lastSu, toMs(md?.su)) };
}

export async function pushMeta(uid, m, at) {
  const { db, F } = await connect();
  return quiet(F.setDoc(F.doc(db, 'users', uid), { m, at, su: F.serverTimestamp() }));
}

export async function pushLogs(uid, upserts, deletes, at = Date.now()) {
  const { db, F } = await connect();
  // Old clients see a tombstone. Only privacy-aware clients decode the owner-only payload.
  const ops = [
    ...upserts.map((l) => {
      const payload = l.private ? { personal: JSON.stringify(l), del: true } : { d: JSON.stringify(l) };
      return [l.id, { ...payload, at, su: F.serverTimestamp() }];
    }),
    ...deletes.map((id) => [id, { del: true, at, su: F.serverTimestamp() }]),
  ];
  for (let i = 0; i < ops.length; i += 400) {
    const b = F.writeBatch(db);
    for (const [id, data] of ops.slice(i, i + 400)) b.set(F.doc(db, 'users', uid, 'logs', id), data);
    quiet(b.commit());
  }
}

// Live changes from my other devices (my own writes are skipped).
export async function watchAccount(uid, sinceMs, { onMeta, onLogs, onError }) {
  const { db, F } = await connect();
  const q = F.query(F.collection(db, 'users', uid, 'logs'), F.where('su', '>', F.Timestamp.fromMillis(sinceMs || 0)), F.orderBy('su'));
  const uns = [
    F.onSnapshot(F.doc(db, 'users', uid), (s) => { if (!s.metadata.hasPendingWrites && s.exists()) onMeta(s.data()); }, onError),
    F.onSnapshot(q, (s) => {
      const ch = s.docChanges().filter((c) => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites)
        .map((c) => { const x = c.doc.data(); return { id: c.doc.id, d: x.personal || x.d, del: !!x.del && !x.personal, at: x.at || 0, suMs: toMs(x.su) }; });
      if (ch.length) onLogs(ch);
    }, onError),
  ];
  return () => uns.forEach((u) => u());
}

// ---------- push notifications ----------
// pushSubs/{uid}_{hash}: this device's push endpoint and reminder choices (see push-schedule.js).
export async function savePushSub(id, data) {
  const { db, F } = await connect();
  return withTimeout(F.setDoc(F.doc(db, 'pushSubs', id), data, { merge: true }));
}

export async function deletePushSub(id) {
  const { db, F } = await connect();
  return withTimeout(F.deleteDoc(F.doc(db, 'pushSubs', id)), 6000);
}
