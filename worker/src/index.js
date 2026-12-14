// LifeForge push Worker (Cloudflare). Runs every 5 minutes for daily reminders and group alerts,
// and answers two small requests from the app: POST /test and POST /sweep.
import { firestore } from './firestore.js';
import { vapidKey, sendPush } from './webpush.js';
import { reminders, sweep, test } from './core.js';

function setup(env) {
  // EMULATOR="host:firestorePort,host:authPort" points at the Firebase emulators (local testing only).
  const [fsHost, authHost] = (env.EMULATOR || '').split(',');
  const emulator = fsHost ? { firestore: fsHost, auth: authHost } : null;
  const fs = firestore({ projectId: env.PROJECT_ID, apiKey: env.API_KEY, email: env.PUSHER_EMAIL, password: env.PUSHER_PASSWORD, emulator });
  let vapid;
  const send = async (sub, message, opts = {}) => {
    vapid ??= await vapidKey(env.VAPID_PUBLIC, env.VAPID_PRIVATE);
    return sendPush(sub, message, { vapid, subject: env.SUBJECT, ...opts });
  };
  return { fs, send, log: (...a) => console.log(...a) };
}

const cors = (env, req) => {
  const origin = req.headers.get('Origin') || '';
  const ok = (env.ALLOWED_ORIGINS || '').split(',').includes(origin);
  return ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {};
};
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export default {
  async scheduled(_event, env, ctx) {
    const s = setup(env);
    ctx.waitUntil((async () => {
      const r = await reminders(s).catch((e) => ({ error: e.message }));
      const g = await sweep(s).catch((e) => ({ error: e.message }));
      console.log('cron', JSON.stringify({ r, g }));
    })());
  },

  async fetch(req, env, ctx) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const { pathname } = new URL(req.url);
    if (req.method !== 'POST') return json({ ok: true, service: 'lifeforge-push' }, 200, h);
    const s = setup(env);
    if (pathname === '/sweep') {
      ctx.waitUntil(sweep(s).catch((e) => console.log('sweep error', e.message)));
      return json({ ok: true }, 202, h);
    }
    if (pathname === '/test') {
      let body;
      try { body = await req.json(); } catch { return json({ ok: false }, 400, h); }
      const r = await test({ ...s, id: body?.id, endpoint: body?.endpoint }).catch((e) => ({ ok: false, why: e.message }));
      console.log('test', JSON.stringify(r));
      return json(r, r.ok ? 200 : 400, h);
    }
    return json({ ok: false }, 404, h);
  },
};
