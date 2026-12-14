// Runs the Worker locally in Node against the Firebase emulators, for end-to-end tests.
//   node worker/dev.mjs  (expects emulators on 8080/9099; listens on 8787)
// POST /__cron runs one scheduled pass. VAPID keys come from ~/.lifeforge (never printed).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import worker from './src/index.js';

const dir = join(homedir(), '.lifeforge');
const env = {
  PROJECT_ID: 'demo-character-wheel', API_KEY: 'demo-key', EMULATOR: '127.0.0.1:8080,127.0.0.1:9099',
  PUSHER_EMAIL: 'push-worker@lifeforge.web.app', PUSHER_PASSWORD: 'local-test-only-password',
  VAPID_PUBLIC: readFileSync(join(dir, 'vapid-public.txt'), 'utf8').trim(),
  VAPID_PRIVATE: readFileSync(join(dir, 'vapid-private.txt'), 'utf8').trim(),
  SUBJECT: 'https://lifeforge.web.app', ALLOWED_ORIGINS: 'http://127.0.0.1:4173,http://localhost:4173',
};

// The Worker's own account in the auth emulator (ignore "already exists").
await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: env.PUSHER_EMAIL, password: env.PUSHER_PASSWORD, returnSecureToken: true }),
}).catch(() => {});

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const url = `http://127.0.0.1:8787${req.url}`;
  if (req.url === '/__cron') {
    const waits = [];
    await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    res.writeHead(200).end('ran');
    return;
  }
  const waits = [];
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env, { waitUntil: (p) => waits.push(p) });
  res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  await Promise.all(waits);
}).listen(8787, '127.0.0.1', () => console.log('push worker dev on :8787'));
