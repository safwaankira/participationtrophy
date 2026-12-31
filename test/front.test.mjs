// The front app (front/server.mjs) and the shop's check of its signature (src/visitor.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { createFront, signVisitor, MAX_BODY } from '../front/server.mjs';
import { signedVisitor, publicKey, VISITOR_PUBLIC_KEY } from '../src/visitor.mjs';
import { visitorAddress } from '../src/shop.mjs';

const { publicKey: pub, privateKey: priv } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519').privateKey;
const NOW = 1798800000000;
let origin, evil, front, deadFront, seen = [], evilHits = 0, base, deadBase;

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
before(async () => {
  origin = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    seen.push({ url: req.url, method: req.method, headers: req.headers, body });
    if (req.url === '/teapot') { res.writeHead(418, { 'cache-control': 'public, max-age=86400', 'content-security-policy': "default-src 'self'", 'x-content-type-options': 'nosniff', connection: 'close' }); return res.end('short and stout'); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true }));
  });
  evil = http.createServer((req, res) => { evilHits++; res.end('evil'); });
  const op = await listen(origin), ep = await listen(evil);
  evil.port = ep;
  front = createFront({ origin: `http://127.0.0.1:${op}`, key: priv, now: () => NOW });
  base = `http://127.0.0.1:${await listen(front)}`;
  const gone = http.createServer(), closed = await listen(gone); await new Promise(r => gone.close(r)); // a port that now refuses
  deadFront = createFront({ origin: `http://127.0.0.1:${closed}`, key: priv });
  deadBase = `http://127.0.0.1:${await listen(deadFront)}`;
});
after(() => { for (const s of [origin, evil, front, deadFront]) { s.closeAllConnections(); s.close(); } });

const last = () => seen.at(-1);
const raw = (port, text) => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(text)); let out = '';
  s.on('data', c => out += c); s.on('end', () => resolve(out)); s.on('error', reject);
});
const frontPort = () => new URL(base).port;

test('forwards method, path, query, body and status, and passes cache and security headers', async () => {
  const r = await fetch(`${base}/api/inspect?x=1&y=2`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"url":"https://example.com"}' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(last().method, 'POST'); assert.equal(last().url, '/api/inspect?x=1&y=2'); assert.equal(last().body, '{"url":"https://example.com"}');
  assert.equal(last().headers.host, `127.0.0.1:${origin.address().port}`);
  const t = await fetch(`${base}/teapot`);
  assert.equal(t.status, 418); assert.equal(await t.text(), 'short and stout');
  assert.equal(t.headers.get('cache-control'), 'public, max-age=86400');
  assert.equal(t.headers.get('content-security-policy'), "default-src 'self'");
  assert.equal(t.headers.get('x-content-type-options'), 'nosniff');
});

test('signs the address from Fly-Client-IP, and the shop accepts it', async () => {
  await fetch(`${base}/`, { headers: { 'fly-client-ip': '203.0.113.7' } });
  const h = last().headers;
  assert.equal(h['x-visitor'], '203.0.113.7');
  assert.equal(signedVisitor(h, pub, NOW), '203.0.113.7');
  assert.equal(signedVisitor(h, pub, NOW + 2 * 60000), '203.0.113.7', 'two minutes of skew is allowed');
  assert.equal(h['fly-client-ip'], undefined, 'address headers are not passed on unsigned');
});

test('x-visitor headers a visitor sends are stripped', async () => {
  const forged = signVisitor('6.6.6.6', other, NOW);
  await fetch(`${base}/`, { headers: { 'x-visitor': '6.6.6.6', 'x-visitor-sig': forged, 'x-visitor-extra': '1', 'x-forwarded-for': '6.6.6.6' } });
  const h = last().headers;
  assert.equal(h['x-visitor'], undefined); assert.equal(h['x-visitor-sig'], undefined); assert.equal(h['x-visitor-extra'], undefined); assert.equal(h['x-forwarded-for'], undefined);
  await fetch(`${base}/`, { headers: { 'fly-client-ip': '203.0.113.8', 'x-visitor': '6.6.6.6', 'x-visitor-sig': forged } });
  assert.equal(last().headers['x-visitor'], '203.0.113.8');
  assert.equal(signedVisitor(last().headers, pub, NOW), '203.0.113.8');
});

test('the shop falls back to the old rule when the signature is forged, expired or missing', () => {
  const sock = '10.0.0.1', h = { 'fly-client-ip': '198.51.100.4' };
  const addr = headers => signedVisitor(headers, pub, NOW) || visitorAddress(headers, sock, 'fly-client-ip');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7', 'x-visitor-sig': signVisitor('203.0.113.7', priv, NOW) }), '203.0.113.7');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7', 'x-visitor-sig': signVisitor('203.0.113.7', other, NOW) }), '198.51.100.4', 'forged: other key');
  assert.equal(addr({ ...h, 'x-visitor': '6.6.6.6', 'x-visitor-sig': signVisitor('203.0.113.7', priv, NOW) }), '198.51.100.4', 'forged: other address');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7', 'x-visitor-sig': signVisitor('203.0.113.7', priv, NOW - 3 * 60000) }), '198.51.100.4', 'expired');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7', 'x-visitor-sig': signVisitor('203.0.113.7', priv, NOW + 3 * 60000) }), '198.51.100.4', 'from the future');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7' }), '198.51.100.4', 'missing signature');
  assert.equal(addr({ ...h, 'x-visitor': '203.0.113.7', 'x-visitor-sig': 'nope' }), '198.51.100.4', 'junk signature');
  assert.equal(addr(h), '198.51.100.4', 'missing');
  assert.equal(signedVisitor({ 'x-visitor': ['1.1.1.1'], 'x-visitor-sig': 'a' }, pub, NOW), null);
  assert.equal(signedVisitor({ 'x-visitor': '1.1.1.1', 'x-visitor-sig': signVisitor('1.1.1.1', priv, NOW) }, null, NOW), null);
  assert.equal(publicKey(VISITOR_PUBLIC_KEY).asymmetricKeyType, 'ed25519', 'the committed public key loads');
});

test('never forwards to another host: absolute-form, // paths and Host tricks', async () => {
  const ev = `127.0.0.1:${evil.port}`;
  const a = await raw(frontPort(), `GET http://${ev}/x HTTP/1.1\r\nHost: ${ev}\r\nConnection: close\r\n\r\n`);
  assert.match(a, /^HTTP\/1\.1 400/);
  const star = await raw(frontPort(), `OPTIONS * HTTP/1.1\r\nHost: ${ev}\r\nConnection: close\r\n\r\n`);
  assert.match(star, /^HTTP\/1\.1 400/);
  const b = await raw(frontPort(), `GET //${ev}/x HTTP/1.1\r\nHost: ${ev}\r\nConnection: close\r\n\r\n`);
  assert.match(b, /^HTTP\/1\.1 200/);
  assert.equal(last().url, `//${ev}/x`, 'the // path goes to the origin as a path');
  assert.equal(last().headers.host, `127.0.0.1:${origin.address().port}`);
  await raw(frontPort(), `GET /y HTTP/1.1\r\nHost: ${ev}\r\nX-Forwarded-Host: ${ev}\r\nConnection: close\r\n\r\n`);
  assert.equal(last().headers.host, `127.0.0.1:${origin.address().port}`);
  assert.equal(evilHits, 0);
});

test('caps the request body', async () => {
  const n = seen.length;
  const big = await fetch(`${base}/api/inspect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(MAX_BODY + 1) });
  assert.equal(big.status, 413); assert.deepEqual(await big.json(), { message: 'Paste one link.' });
  assert.equal(seen.length, n, 'never reached the shop');
  const chunked = await raw(frontPort(), `POST /api/inspect HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${(MAX_BODY + 10).toString(16)}\r\n${'y'.repeat(MAX_BODY + 10)}\r\n0\r\n\r\n`);
  assert.match(chunked, /^HTTP\/1\.1 413/);
});

test('answers a short 502 page when the Sprite is unreachable', async () => {
  const r = await fetch(`${deadBase}/`);
  assert.equal(r.status, 502);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(await r.text(), /not answering/);
});

test('its own health check never reaches the origin', async () => {
  const n = seen.length;
  const r = await fetch(`${base}/healthz-front`);
  assert.equal(r.status, 200); assert.equal(seen.length, n);
});
