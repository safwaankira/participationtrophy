// Small local fixture server for the judge tests. Exports only; no side effects on import.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages');

export async function startFixtures() {
  const hits = new Map();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const port = server.address().port;
    const send = (status, body, type = 'text/html; charset=utf-8', headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
    switch (u.pathname) {
      case '/missing': return send(404, '<h1>Not found</h1>');
      case '/forbidden': return send(403, '<h1>Forbidden</h1>');
      case '/broken': return send(500, await fs.readFile(path.join(PAGES, 'broken.html')));
      case '/go-local': return send(302, '', 'text/plain', { location: `http://localhost:${port}/clean.html` });
      case '/go-private': return send(302, '', 'text/plain', { location: `http://10.0.0.1/clean.html` });
      case '/go-clean': return send(301, '', 'text/plain', { location: `/clean.html` });
      case '/loop': return send(302, '', 'text/plain', { location: `/loop?n=${(+u.searchParams.get('n') || 0) + 1}` });
      case '/head-405': return req.method === 'HEAD' ? send(405, '') : send(404, 'gone');
      // A cold start: the first request waits 6 s, every later one answers at once.
      case '/slow-first': {
        const n = (hits.get(u.pathname) || 0) + 1; hits.set(u.pathname, n);
        if (n === 1) await new Promise(r => setTimeout(r, 6000));
        return send(200, await fs.readFile(path.join(PAGES, 'clean.html')));
      }
      // What the Sprite egress proxy answers for a request that names a raw IP.
      case '/egress-refused': return send(400, 'malformed authority: names an IP address', 'text/plain', { 'x-sprite-egress-error': 'malformed_authority' });
    }
    try {
      const file = path.join(PAGES, path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''));
      if (!file.startsWith(PAGES)) return send(400, 'bad');
      send(200, await fs.readFile(file));
    } catch { send(404, '<h1>Not found</h1>'); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}
