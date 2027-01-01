import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createShop, visitorAddress, describeHeaders } from './shop.mjs';
import { publicKey, signedVisitor } from './visitor.mjs';
import { sprites, local } from './driver.mjs';
import { githubGet, askClerk } from './connectors.mjs';
import { nightRun, withCurrentLinks } from './nightly.mjs';
import { createMatcher } from './pinecone.mjs';

const root = path.resolve(import.meta.dirname, '..');
const onSprite = process.env.JUDGE_DRIVER === 'sprites';
const dataDir = process.env.DATA_DIR || path.join(root, 'var');
const book = JSON.parse(fs.readFileSync(path.join(root, 'data/flops.json'), 'utf8'));
const samplePath = path.join(root, 'data/sample.json');
const mine = JSON.parse(fs.readFileSync(path.join(root, 'data/mine.json'), 'utf8'));
const accuracyPath = path.join(root, 'data/accuracy.json');
// Precision as checked by an AI reviewer (see README), written by the accuracy run. Shown only when the file exists.
const accuracy = () => { try { return { accuracy: JSON.parse(fs.readFileSync(accuracyPath, 'utf8')) }; } catch { return {}; } };
// Pinecone through the Sprites connector, only on the Sprite (the gateway answers nowhere else).
const matcher = onSprite && process.env.PINECONE_CONNECTION ? createMatcher({ base: `http://sprite.internal/v1/gateway/pinecone/${process.env.PINECONE_CONNECTION}`, flops: book }) : null;
// The model is asked only when a connector is configured, so the page can say who writes the engraving.
// ENGRAVE=off|clerk|both: what the model may write. clerk (default): only the clerk's line.
const ENGRAVE = ['off', 'clerk', 'both'].includes(process.env.ENGRAVE) ? process.env.ENGRAVE : 'clerk';
const ask = process.env.DEEPSEEK_CONNECTION && ENGRAVE !== 'off' ? input => askClerk(input, { want: ENGRAVE }) : null;
const shop = createShop({ driver: onSprite ? sprites : local, github: githubGet(), ask, engrave: ENGRAVE, matcher, dataDir, flops: book });

const nightKey = Buffer.from(randomBytes(24).toString('hex'));
fs.writeFileSync(path.join(dataDir, 'night.key'), nightKey, { mode: 0o600 });

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
// Every file the page needs is read once at start; nothing a visitor types becomes a path.
const files = new Map();
(function add(dir, at) { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) add(p, `${at}${f.name}/`); else files.set(at + f.name, { body: fs.readFileSync(p), type: TYPES[path.extname(f.name)] || 'application/octet-stream' }); } })(path.join(root, 'public'), '/');
files.set('/', files.get('/index.html'));

const HEAD = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
const json = (res, status, body) => { res.writeHead(status, { ...HEAD, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
// Only the one header the Sprite proxy really sets is trusted (CLIENT_IP_HEADER), and only on a Sprite.
// LOG_HEADER_NAMES=1: for requests to / only, log header names and the shape of address headers, never values.
const logHeaderNames = process.env.LOG_HEADER_NAMES === '1';
// A visitor address signed by the front app (src/visitor.mjs) wins; otherwise exactly the old rule.
const visitorKey = publicKey(process.env.VISITOR_PUBLIC_KEY || undefined);
const address = req => signedVisitor(req.headers, visitorKey) || visitorAddress(req.headers, req.socket.remoteAddress, onSprite ? process.env.CLIENT_IP_HEADER : '');

const server = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://shop').pathname;
    if (logHeaderNames && p === '/') console.log('headers', JSON.stringify(describeHeaders(req.headers, req.socket.remoteAddress)));
    if (req.method === 'POST' && p === '/api/inspect') {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2000) return json(res, 413, { message: 'Paste one link.' }); }
      let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { message: 'Paste one link.' }); }
      const r = await shop.inspect(body?.url, address(req));
      return json(res, r.status, r.body);
    }
    if (req.method === 'POST' && p === '/api/night') { // only the automation inside this Sprite can read the key file
      const given = Buffer.from(String(req.headers['x-night'] || ''));
      if (given.length !== nightKey.length || !timingSafeEqual(given, nightKey)) return json(res, 404, { message: 'Nothing here.' });
      return json(res, 200, await nightRun(shop, path.join(root, 'data/mine.json')));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { message: 'Not here.' });
    if (p === '/api/cabinet') return json(res, 200, { ...book, night: withCurrentLinks(shop.lastNight(), mine), proof: shop.proof(), ...accuracy() });
    if (p === '/api/proof') return json(res, 200, shop.proof());
    if (p === '/api/sample') return fs.existsSync(samplePath) ? json(res, 200, JSON.parse(fs.readFileSync(samplePath, 'utf8'))) : json(res, 404, { message: 'No sample yet.' });
    const m = /^\/api\/inspect\/([0-9a-f]{32})(?:\/shot\/(desktop|phone))?$/.exec(p);
    if (m) {
      const j = shop.load(m[1]);
      if (!j) return json(res, 404, { message: 'That slip has been thrown away. Slips are kept for a day.' });
      if (!m[2]) return json(res, 200, j);
      if (!j.photos?.includes(m[2])) return json(res, 404, { message: 'No photo.' });
      res.writeHead(200, { ...HEAD, 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' });
      return fs.createReadStream(shop.shotPath(m[1], m[2])).pipe(res);
    }
    const f = files.get(p);
    if (!f) return json(res, 404, { message: 'Nothing here.' });
    res.writeHead(200, { ...HEAD, 'content-type': f.type, 'content-length': f.body.length, 'cache-control': /^\/(t|fonts|sample)\//.test(p) ? 'public, max-age=86400' : 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : f.body);
  } catch (e) { console.error('request failed', String(e.message || e).slice(0, 200)); if (!res.headersSent) json(res, 500, { message: 'Something fell off the shelf. Try again.' }); else res.end(); }
});
server.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => console.log(`open on ${server.address().port}, judge runs in a ${shop.proof().judgeRunsIn}`));
shop.sweep(); setInterval(() => shop.sweep(), 10 * 60000).unref();
