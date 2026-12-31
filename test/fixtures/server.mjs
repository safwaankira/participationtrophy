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
      // A bot wall in front of the page (403 with a challenge page): couldn't tell, never broken.
      case '/botwall': return send(403, await fs.readFile(path.join(PAGES, 'botwall.html')), undefined, { 'cf-mitigated': 'challenge' });
      // A free host waking a sleeping app answers 503 with a "waking up" page.
      case '/asleep': return send(503, await fs.readFile(path.join(PAGES, 'asleep.html')));
      // A bot manager: bare clients are sent to an error page, browser-like requests are served.
      case '/needs-browser': return req.headers['accept-language'] ? send(200, '<p>ok</p>') : send(302, '', 'text/plain', { location: '/missing' });
    }
    // A one-page app that answers 404 to every direct request, then draws the page in the browser.
    if (u.pathname.startsWith('/spa/')) {
      return send(404, `<!doctype html><title>Explorer</title><div id="app"></div><script>document.getElementById('app').innerHTML = '<h1>Record ${u.pathname.slice(5).replace(/[^\w/]/g, '')}</h1><p>' + 'Summary messages transactions balance memo created by the agent on the test network today '.repeat(3) + '</p>';</script>`);
    }
    switch (u.pathname) {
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
