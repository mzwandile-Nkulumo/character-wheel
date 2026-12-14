// Checks the Worker's Web Push crypto against an independent decoder built on node:crypto.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createDecipheriv, hkdfSync, createPublicKey, verify, randomBytes } from 'node:crypto';
import { encrypt, vapidKey, vapidHeader, sendPush, b64u } from '../worker/src/webpush.js';

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const hk = (salt, ikm, info, n) => Buffer.from(hkdfSync('sha256', ikm, salt, info, n));

// RFC 8291 decryption, written separately from the code under test.
function decrypt(body, ua, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = hk(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'single record ends with the 0x02 delimiter');
  return plain.subarray(0, -1).toString('utf8');
}

function browser() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const authSecret = randomBytes(16);
  return { ua, authSecret, sub: { p256dh: b64(ua.getPublicKey()), auth: b64(authSecret) } };
}

function vapidPair() {
  const e = createECDH('prime256v1');
  e.generateKeys();
  return { pub: b64(e.getPublicKey()), priv: b64(e.getPrivateKey()) };
}

test('a pushed message decrypts to the original text in the browser', async () => {
  const { ua, authSecret, sub } = browser();
  const msg = JSON.stringify({ title: 'LifeForge', body: 'Log today’s quests ✓' });
  const body = Buffer.from(await encrypt(msg, sub.p256dh, sub.auth));
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(decrypt(body, ua, authSecret), msg);
});

test('VAPID header is a valid ES256 token for the push service origin', async () => {
  const { pub, priv } = vapidPair();
  const vapid = await vapidKey(pub, priv);
  const h = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', vapid, 'https://lifeforge.web.app', 1_800_000_000_000);
  const [, token, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, pub);
  const [hd, cl, sig] = token.split('.');
  const claims = JSON.parse(Buffer.from(cl, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://lifeforge.web.app');
  assert.equal(claims.exp, 1_800_000_000 + 12 * 3600);
  const raw = b64u.decode(pub);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64(raw.slice(1, 33)), y: b64(raw.slice(33)) }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('sendPush posts an encrypted body with the push headers', async () => {
  const { ua, authSecret, sub } = browser();
  const { pub, priv } = vapidPair();
  let seen;
  const status = await sendPush({ ...sub, endpoint: 'https://web.push.apple.com/QXyz' }, { title: 't', body: 'b' }, {
    vapid: await vapidKey(pub, priv), subject: 'https://lifeforge.web.app',
    fetchFn: async (url, init) => { seen = { url, init }; return { status: 201 }; },
  });
  assert.equal(status, 201);
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(seen.init.headers.TTL, '86400');
  assert.match(seen.init.headers.Authorization, /^vapid t=.+, k=/);
  assert.deepEqual(JSON.parse(decrypt(Buffer.from(seen.init.body), ua, authSecret)), { title: 't', body: 'b' });
});
