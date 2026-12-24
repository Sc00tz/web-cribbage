// Web Push ("your turn" notifications) with no dependencies: VAPID (RFC 8292) signs each
// request and the message is encrypted for the browser (RFC 8291, aes128gcm).
import fs from 'node:fs';
import path from 'node:path';
import { createECDH, createPrivateKey, generateKeyPairSync, sign, randomBytes, createHmac, createCipheriv } from 'node:crypto';

// Browsers' push services. Subscriptions anywhere else are refused: otherwise a signed-in
// user could make this server send requests to any address (including your own network).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function validSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  let url;
  try { url = new URL(String(sub.endpoint)); } catch { return null; }
  if (url.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const p256dh = Buffer.from(String(sub.keys?.p256dh ?? ''), 'base64url');
  const auth = Buffer.from(String(sub.keys?.auth ?? ''), 'base64url');
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  return { endpoint: url.href, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } };
}

const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const b64u = (b) => Buffer.from(b).toString('base64url');

/** Encrypts a push message for one browser (RFC 8291). Exported for tests. */
export function encrypt(plaintext, uaPublic, authSecret, { salt = randomBytes(16), ecdh } = {}) {
  if (!ecdh) { ecdh = createECDH('prime256v1'); ecdh.generateKeys(); }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export class Push {
  constructor(dir) {
    this.file = path.join(dir, 'vapid.json');
    let d;
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    if (!d?.jwk) {
      // Generated once and kept: changing it would silently break every subscription.
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      d = { jwk: privateKey.export({ format: 'jwk' }) };
      fs.writeFileSync(this.file, JSON.stringify(d), { mode: 0o600 });
    }
    this.key = createPrivateKey({ key: d.jwk, format: 'jwk' });
    this.publicKey = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(d.jwk.x, 'base64url'), Buffer.from(d.jwk.y, 'base64url')]));
    this.subject = process.env.VAPID_SUBJECT || null; // falls back to the site's own address
    this.jwts = new Map(); // audience -> { jwt, exp }
  }

  jwt(audience, subject) {
    const hit = this.jwts.get(audience);
    if (hit && hit.exp - Date.now() / 1000 > 3600) return hit.jwt;
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud: audience, exp, sub: this.subject || subject || 'mailto:cribbage@localhost' }));
    const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: this.key, dsaEncoding: 'ieee-p1363' });
    const jwt = `${head}.${claims}.${b64u(sig)}`;
    this.jwts.set(audience, { jwt, exp });
    return jwt;
  }

  /** Sends one message. Returns 'ok', 'gone' (drop the subscription) or 'error'. */
  async send(sub, payload, { subject, ttl = 6 * 3600, urgency = 'high', topic } = {}) {
    try {
      const url = new URL(sub.endpoint);
      const body = encrypt(JSON.stringify(payload), Buffer.from(sub.keys.p256dh, 'base64url'), Buffer.from(sub.keys.auth, 'base64url'));
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `vapid t=${this.jwt(url.origin, subject)}, k=${this.publicKey}`,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(ttl),
          urgency,
          ...(topic ? { topic } : {}),
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) return 'gone';
      if (!res.ok) {
        console.error(`Push to ${url.hostname} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
        return 'error';
      }
      return 'ok';
    } catch (e) {
      console.error('Push failed:', e.message);
      return 'error';
    }
  }
}
