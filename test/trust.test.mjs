// The Sprite egress CA path, tested on the Mac with a throwaway self-signed CA.
// Its own file because prepareTrust changes Node's default CAs for the whole process.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareTrust, visit, NSS_NICK } from '../judge/visit.mjs';
import { safeRequest } from '../judge/urlcheck.mjs';
import { findings } from '../src/verdict.mjs';

const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
let tmp, server, base, good, wrong;

function makeCert(dir, name) {
  const key = path.join(dir, `${name}.key`), crt = path.join(dir, `${name}.pem`);
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', crt, '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-days', '1'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`openssl: ${r.stderr}`);
  return { key, crt };
}

// A stand-in for certutil that records its arguments and succeeds.
function fakeCertutil(calls) {
  return (cmd, args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-trust-'));
  good = makeCert(tmp, 'good');
  wrong = makeCert(tmp, 'wrong');
  const page = await fs.readFile(path.join(PAGES, 'clean.html'));
  server = https.createServer({ key: await fs.readFile(good.key), cert: await fs.readFile(good.crt) }, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(req.method === 'HEAD' ? undefined : page);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `https://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise(r => server.close(r));
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('Sprite egress CA', { concurrency: false }, () => {
  test('no CA file (the Mac): skipped, certutil never runs', () => {
    const calls = [];
    const r = prepareTrust({ caPath: path.join(tmp, 'nope.pem'), run: fakeCertutil(calls) });
    assert.deepEqual(r, { active: false });
    assert.equal(calls.length, 0);
  });

  test('creates the NSS db once, then delete-then-add every launch', () => {
    const nssDir = path.join(tmp, 'nssdb');
    const calls = [];
    assert.deepEqual(prepareTrust({ caPath: wrong.crt, nssDir, run: fakeCertutil(calls) }), { active: true });
    const db = `sql:${nssDir}`;
    assert.deepEqual(calls, [
      ['-d', db, '-N', '--empty-password'],
      ['-d', db, '-D', '-n', NSS_NICK],
      ['-d', db, '-A', '-t', 'C,,', '-n', NSS_NICK, '-i', wrong.crt],
    ]);
    writeFileSync(path.join(nssDir, 'cert9.db'), ''); // what certutil -N leaves behind
    calls.length = 0;
    prepareTrust({ caPath: wrong.crt, nssDir, run: fakeCertutil(calls) });
    assert.deepEqual(calls.map(a => a[2]), ['-D', '-A'], 'no second -N');
  });

  test('certutil missing: couldn\'t tell with that reason, no browser, no finding', async () => {
    const t = { caPath: good.crt, nssDir: path.join(tmp, 'nss-missing'), certutil: 'pt-no-such-certutil' };
    assert.match(prepareTrust(t).error, /certutil is missing/);
    const r = await visit(base + '/', { allowLocal: true, out: path.join(tmp, 'v-missing'), trust: t });
    assert.match(r.notJudged, /certutil is missing/);
    assert.match(r.couldNotTell.join(' '), /certutil is missing/);
    assert.equal(r.shots.length, 0);
    assert.deepEqual(findings(r, null), []);
  });

  test('wrong CA trusted: certificate failure is couldn\'t tell, not broken_page', async () => {
    const calls = [];
    const t = { caPath: wrong.crt, nssDir: path.join(tmp, 'nssdb'), run: fakeCertutil(calls) };
    const n = await safeRequest(base + '/', { allowLocal: true, method: 'HEAD' });
    assert.equal(n.status, null, 'Node refuses the unknown certificate');
    const r = await visit(base + '/', { allowLocal: true, out: path.join(tmp, 'v-wrong'), trust: t });
    assert.match(String(r.notJudged), /certificate problem on the judge's side/, JSON.stringify(r.errors));
    assert.deepEqual(findings(r, null), []);
  });

  test('right CA trusted: Node and the page load both succeed with checks on', async () => {
    const calls = [];
    const t = { caPath: good.crt, nssDir: path.join(tmp, 'nssdb'), run: fakeCertutil(calls) };
    assert.deepEqual(prepareTrust(t), { active: true });
    const n = await safeRequest(base + '/', { allowLocal: true, method: 'HEAD' });
    assert.equal(n.status, 200, JSON.stringify(n));
    const r = await visit(base + '/', { allowLocal: true, out: path.join(tmp, 'v-good'), trust: t });
    assert.equal(r.notJudged, null);
    assert.equal(r.status, 200, JSON.stringify(r.errors));
    assert.equal(r.ok, true);
    assert.deepEqual(findings(r, null), []);
  });
});
