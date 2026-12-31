// URL rules: every refused form, DNS answers that point inside, and checked redirects.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkUrlSyntax, checkHost, checkUrl, isPublicAddress, safeRequest, MAX_REDIRECTS } from '../judge/urlcheck.mjs';
import { startFixtures } from './fixtures/server.mjs';

const refused = (u, re, opts) => {
  const r = checkUrlSyntax(u, opts);
  assert.equal(r.ok, false, `${u} should be refused`);
  if (re) assert.match(r.reason, re, u);
};
const lookupOf = list => async () => list.map(a => ({ address: a, family: a.includes(':') ? 6 : 4 }));

describe('syntax rules', () => {
  test('schemes other than http and https', () => {
    for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/', 'data:text/html,hi', 'gopher://example.com/', 'ws://example.com/', 'chrome://settings']) refused(u, /scheme/);
  });
  test('not a URL', () => { for (const u of ['', 'example.com', 'http//x', 'http://']) refused(u); });
  test('credentials in the URL', () => { refused('https://user:pw@example.com/', /credentials/); refused('https://user@example.com/', /credentials/); });
  test('ports outside the list', () => {
    for (const p of ['22', '25', '3000', '6379', '9200']) refused(`http://example.com:${p}/`, /port/);
    for (const p of ['80', '443', '8080', '8443']) assert.equal(checkUrlSyntax(`http://example.com:${p}/`).ok, true, p);
  });
  test('IPv4 literals in every form', () => {
    for (const u of ['http://127.0.0.1/', 'http://8.8.8.8/', 'http://2130706433/', 'http://0x7f000001/', 'http://0x7f.0.0.1/',
      'http://0177.0.0.1/', 'http://127.1/', 'http://169.254.169.254/latest/meta-data/', 'http://0/', 'http://10.0.0.1./']) refused(u, /IP address/);
  });
  test('IPv6 literals in every form', () => {
    for (const u of ['http://[::1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[fe80::1]/', 'http://[fc00::1]/', 'http://[2606:4700::1111]/']) refused(u, /IP address/);
  });
  test('internal names', () => {
    for (const u of ['http://localhost/', 'http://LOCALHOST./', 'http://app.localhost/', 'http://sprite.internal/', 'http://_api.internal/', 'http://printer.local/',
      'http://nas.lan/', 'http://x.home.arpa/', 'http://box.localdomain/', 'http://wiki.corp/', 'http://intranet.intranet/', 'http://db.private/']) refused(u, /internal/);
  });
  test('single-label and numeric top-level hosts', () => {
    refused('http://router/', /single-label/);
    refused('http://metadata/', /single-label/);
    // WHATWG parsing already rejects a numeric last label as a bad IPv4 address.
    refused('http://foo.123/');
    refused('http://foo.0x1f/');
  });
  test('ordinary public hosts pass', () => {
    for (const u of ['https://example.com', 'http://coldexit.fly.dev/x?y=1', 'https://swarmdeepsea.github.io/morning-box/', 'https://internal.example.com/']) assert.equal(checkUrlSyntax(u).ok, true, u);
  });
  test('test allowance is exactly the host 127.0.0.1, and only when the option is passed', () => {
    assert.equal(checkUrlSyntax('http://127.0.0.1:4173/', { allowLocal: true }).ok, true);
    refused('http://127.0.0.1:4173/');
    refused('http://127.0.0.2/', /IP/, { allowLocal: true });
    refused('http://localhost/', /internal/, { allowLocal: true });
    refused('http://[::1]/', /IP/, { allowLocal: true });
    refused('http://10.0.0.1/', /IP/, { allowLocal: true });
  });
});

describe('addresses', () => {
  test('non-public IPv4 ranges', () => {
    for (const a of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1',
      '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.1', '198.51.100.1', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255']) assert.equal(isPublicAddress(a), false, a);
  });
  test('non-public IPv6 ranges', () => {
    for (const a of ['::', '::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '2001:db8::1', '2002::1', '2001::1', '3fff::1']) assert.equal(isPublicAddress(a), false, a);
  });
  test('public addresses', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '93.184.215.14', '172.32.0.1', '2606:4700::1111', '2a00:1450:4001::200e']) assert.equal(isPublicAddress(a), true, a);
    assert.equal(isPublicAddress('not-an-ip'), false);
  });
});

describe('DNS answers', () => {
  test('a name that resolves to a private address is refused', async () => {
    for (const a of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '198.18.0.1', '::1', 'fd00::1']) {
      const r = await checkHost('evil.example', { lookup: lookupOf([a]) });
      assert.equal(r.ok, false, a);
      assert.equal(r.code, 'REFUSED', a);
    }
  });
  test('one private address among public ones is enough to refuse', async () => {
    const r = await checkHost('mixed.example', { lookup: lookupOf(['93.184.215.14', '10.0.0.5']) });
    assert.equal(r.code, 'REFUSED');
  });
  test('public answers pass; no answer is ENOTFOUND', async () => {
    assert.equal((await checkHost('ok.example', { lookup: lookupOf(['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c']) })).ok, true);
    const nf = await checkHost('nope.example', { lookup: async () => { const e = new Error('x'); e.code = 'ENOTFOUND'; throw e; } });
    assert.equal(nf.code, 'ENOTFOUND');
    assert.equal((await checkHost('empty.example', { lookup: lookupOf([]) })).code, 'ENOTFOUND');
  });
  test('checkUrl runs syntax first, then DNS', async () => {
    assert.equal((await checkUrl('http://10.0.0.1/', { lookup: lookupOf(['93.184.215.14']) })).code, 'REFUSED');
    assert.equal((await checkUrl('http://rebind.example/', { lookup: lookupOf(['127.0.0.1']) })).ok, false);
  });
});

describe('safeRequest redirects', () => {
  let fx;
  before(async () => { fx = await startFixtures(); });
  after(() => fx.close());
  test('a redirect to localhost is refused even with the test allowance', async () => {
    const r = await safeRequest(fx.base + '/go-local', { allowLocal: true });
    assert.equal(r.status, null);
    assert.equal(r.code, 'REFUSED');
  });
  test('a redirect to a private IP is refused', async () => {
    const r = await safeRequest(fx.base + '/go-private', { allowLocal: true });
    assert.equal(r.code, 'REFUSED');
  });
  test(`more than ${MAX_REDIRECTS} redirects stop`, async () => {
    const r = await safeRequest(fx.base + '/loop', { allowLocal: true });
    assert.equal(r.code, 'REDIRECTS');
  });
  test('an allowed redirect is followed', async () => {
    const r = await safeRequest(fx.base + '/go-clean', { allowLocal: true });
    assert.equal(r.status, 200);
    assert.match(r.finalUrl, /clean\.html$/);
  });
});
