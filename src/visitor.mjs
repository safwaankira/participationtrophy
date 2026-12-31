// The front app (front/, https://participationtrophy.fly.dev) sits in front of this Sprite, so the
// Sprite proxy's fly-client-ip is the front's address for everybody. The front reads the visitor's
// address from Fly's own Fly-Client-IP header and signs `address|unixMinute` with an Ed25519 key it
// holds as a Fly secret. The shop holds only the PUBLIC key below, so it has no secret to leak.
// Anything unsigned, older than 2 minutes, or forged returns null and the shop does what it did before.
import { createPublicKey, verify } from 'node:crypto';

export const VISITOR_PUBLIC_KEY = 'MCowBQYDK2VwAyEAXKaruNXbxwYwQ1qDIqiT54eRHJU+oYMElkjjrg4WEcg=';
export const SKEW_MINUTES = 2;

export const publicKey = (b64 = VISITOR_PUBLIC_KEY) => createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });

export function signedVisitor(headers, key, now = Date.now()) {
  const a = headers['x-visitor'], s = headers['x-visitor-sig'];
  if (!key || typeof a !== 'string' || typeof s !== 'string') return null;
  if (!/^[0-9A-Fa-f.:]{2,45}$/.test(a) || !/^[A-Za-z0-9_-]{86}$/.test(s)) return null;
  const sig = Buffer.from(s, 'base64url'), m = Math.floor(now / 60000);
  for (let d = -SKEW_MINUTES; d <= SKEW_MINUTES; d++) {
    try { if (verify(null, Buffer.from(`${a}|${m + d}`), key, sig)) return a; } catch { return null; }
  }
  return null;
}
