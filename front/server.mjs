// The front app on Fly (https://participationtrophy.fly.dev). It only forwards to the shop's Sprite
// (ORIGIN) and signs the visitor's address so the shop's per-visitor limit still works. No dependencies.
//   ORIGIN               the Sprite's URL, e.g. https://name.sprites.app (fixed; never taken from a request)
//   VISITOR_SIGNING_KEY  base64 PKCS8 DER Ed25519 private key (Fly secret); without it nothing is signed
import http from 'node:http';
import https from 'node:https';
import { createPrivateKey, sign } from 'node:crypto';

// Hop-by-hop headers, plus address headers the shop must only ever get from us, signed.
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host']);
const DROP_IN = n => HOP.has(n) || n.startsWith('x-visitor') || n.startsWith('fly-') || n.startsWith('x-forwarded-') || n === 'forwarded' || n === 'via' || n === 'x-real-ip';
// The shop takes at most 2000 characters on its only POST; 2000 characters are at most 6000 UTF-8 bytes.
export const MAX_BODY = 6000;
const TIMEOUT = 90000;
const PAGE502 = '<!doctype html><meta charset="utf-8"><title>Shop closed</title><p>The trophy shop is not answering right now. Try again in a minute.</p>\n';

export function signVisitor(address, key, now = Date.now()) {
  return sign(null, Buffer.from(`${address}|${Math.floor(now / 60000)}`), key).toString('base64url');
}

function cleanHeaders(raw, drop) {
  const conn = String(raw.connection || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const out = {};
  for (const [n, v] of Object.entries(raw)) if (!drop(n) && !conn.includes(n)) out[n] = v;
  return out;
}

export function createFront({ origin, key = null, now = Date.now }) {
  const o = new URL(origin);
  if (!/^https?:$/.test(o.protocol) || o.pathname !== '/' || o.search || o.username) throw new Error('ORIGIN must be a bare http(s) origin');
  const lib = o.protocol === 'https:' ? https : http;
  const port = o.port || (o.protocol === 'https:' ? 443 : 80);
  const fail = (res, status, body, type) => { if (res.headersSent) return res.destroy(); res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };

  return http.createServer((req, res) => {
    // Origin-form only: "/path?query". Absolute-form ("http://other/x") and "*" are refused, so the
    // request can never name another host. The path is sent as-is to the fixed origin host.
    if (!req.url.startsWith('/')) return fail(res, 400, 'Bad request.\n', 'text/plain; charset=utf-8');
    // Fly's health check is answered here, so it never wakes the Sprite.
    if (req.url === '/healthz-front') return fail(res, 200, 'ok\n', 'text/plain; charset=utf-8');
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_BODY) return fail(res, 413, JSON.stringify({ message: 'Paste one link.' }), 'application/json');

    const headers = cleanHeaders(req.headers, DROP_IN);
    headers.host = o.host;
    const ip = String(req.headers['fly-client-ip'] || '').split(',').map(s => s.trim()).filter(Boolean).at(-1);
    if (key && ip && /^[0-9A-Fa-f.:]{2,45}$/.test(ip)) { headers['x-visitor'] = ip; headers['x-visitor-sig'] = signVisitor(ip, key, now()); }

    const up = lib.request({ host: o.hostname, port, method: req.method, path: req.url, headers, servername: o.hostname, signal: AbortSignal.timeout(TIMEOUT) }, r => {
      res.writeHead(r.statusCode, cleanHeaders(r.headers, n => HOP.has(n) && n !== 'host'));
      r.pipe(res);
      r.on('error', () => res.destroy());
    });
    let seen = 0, over = false;
    up.on('error', () => { if (!over) fail(res, 502, PAGE502, 'text/html; charset=utf-8'); });
    req.on('data', c => {
      seen += c.length;
      if (seen > MAX_BODY && !over) { over = true; up.destroy(); req.unpipe(up); fail(res, 413, JSON.stringify({ message: 'Paste one link.' }), 'application/json'); req.resume(); }
    });
    req.pipe(up);
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const k = process.env.VISITOR_SIGNING_KEY;
  const key = k ? createPrivateKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'pkcs8' }) : null;
  if (!key) console.log('no VISITOR_SIGNING_KEY: forwarding without signed visitor addresses');
  const front = createFront({ origin: process.env.ORIGIN, key });
  front.requestTimeout = TIMEOUT + 5000;
  front.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => console.log(`front on ${front.address().port} -> ${new URL(process.env.ORIGIN).host}`));
}
