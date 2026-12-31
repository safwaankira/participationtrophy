// Real Chromium against local fixture pages. Each page should produce exactly the finding it is built for.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { visit, LAUNCH_ARGS, blockedHost, ourSideFailure, checkLinks, judgeDoor, findBotWall, findAsleep, reservedHost } from '../judge/visit.mjs';
import { findings, evaluate } from '../src/verdict.mjs';
import { startFixtures } from './fixtures/server.mjs';

let fx, tmp;
before(async () => { fx = await startFixtures(); tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-visit-')); });
after(async () => { await fx.close(); await fs.rm(tmp, { recursive: true, force: true }); });

const run = (p, name) => visit(fx.base + p, { allowLocal: true, out: path.join(tmp, name) });
const reasons = r => findings(r, null).map(f => f.reason);

describe('visit fixtures', { concurrency: 4 }, () => {
  test('clean page: no findings, two screenshots', async () => {
    const r = await run('/clean.html', 'clean');
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.status, 200);
    assert.equal(r.title, 'Clean Corner');
    assert.ok(r.firstContentMs !== null && r.firstContentMs < 5000, `firstContentMs ${r.firstContentMs}`);
    assert.ok(r.wordsFirstScreen >= 30 && r.wordsFirstScreen <= 60, `words ${r.wordsFirstScreen}`);
    assert.equal(r.emptyAt10s, false);
    assert.equal(r.door.locked, false);
    assert.equal(r.links.checked, 1, 'the hash link is the same page as /about.html');
    assert.deepEqual(r.links.dead, []);
    assert.equal(r.madeUp, null);
    assert.equal(r.shots.length, 2);
    for (const s of r.shots) assert.ok((await fs.stat(s)).size > 1000, s);
    assert.deepEqual(reasons(r), []);
  });

  test('500 page is broken_page', async () => {
    const r = await run('/broken', 'broken');
    assert.equal(r.status, 500);
    assert.equal(r.ok, false);
    assert.deepEqual(reasons(r), ['broken_page']);
    assert.match(findings(r, null)[0].say, /500/);
  });

  test('page empty forever is broken_page (empty at 10 s)', async () => {
    const r = await run('/empty.html', 'empty');
    assert.equal(r.status, 200);
    assert.equal(r.emptyAt10s, true);
    assert.equal(r.firstContentMs, null);
    assert.deepEqual(reasons(r), ['broken_page']);
    assert.match(findings(r, null)[0].say, /10 seconds/);
  });

  test('content after 6 s is slow', async () => {
    const r = await run('/slow.html', 'slow');
    assert.equal(r.emptyAt10s, false);
    assert.ok(r.firstContentMs > 5900 && r.firstContentMs < 7500, `firstContentMs ${r.firstContentMs}`);
    assert.ok(r.wordsFirstScreen >= 40, `words measured after content: ${r.wordsFirstScreen}`);
    assert.deepEqual(reasons(r), ['slow']);
  });

  test('slow on both loads: finding uses the faster, both numbers reported', async () => {
    const r = await run('/slow.html', 'slow2');
    assert.equal(r.firstContentRuns.length, 2);
    assert.ok(r.firstContentRuns.every(x => x > 5000), JSON.stringify(r.firstContentRuns));
    assert.equal(r.firstContentMs, Math.min(...r.firstContentRuns));
    const f = findings(r, null)[0];
    assert.equal(f.reason, 'slow');
    assert.deepEqual(f.evidence.runs, r.firstContentRuns);
    assert.match(f.say, /faster of two loads/);
  });

  test('slow only on the first request (cold start) is NOT a finding', async () => {
    const r = await run('/slow-first', 'slow-first');
    assert.equal(r.status, 200);
    assert.equal(r.firstContentRuns.length, 2);
    assert.ok(r.firstContentRuns[0] > 5000, `first ${r.firstContentRuns[0]}`);
    assert.ok(r.firstContentRuns[1] < 5000, `second ${r.firstContentRuns[1]}`);
    assert.equal(r.firstContentMs, r.firstContentRuns[1]);
    assert.deepEqual(reasons(r), []);
  });

  test('fast page loads once only', async () => {
    const r = await run('/about.html', 'about');
    assert.equal(r.firstContentRuns.length, 1);
  });

  test('Sprite proxy refusal is couldn\'t tell, not broken_page', async () => {
    const r = await run('/egress-refused', 'egress');
    assert.match(r.notJudged, /egress proxy/);
    assert.match(r.couldNotTell.join(' '), /egress proxy/);
    assert.deepEqual(reasons(r), []);
  });

  test('page requests to the bridge, metadata, localhost and private IPs are blocked', async () => {
    const r = await run('/internal.html', 'internal');
    assert.equal(r.title, 'blocked,blocked,blocked,blocked');
    assert.ok(r.blockedRequests >= 5, `blocked ${r.blockedRequests}`);
  });

  test('a page that freezes on the phone reload still finishes in time, phone shot is couldn\'t tell', async () => {
    const r = await run('/busy-reload.html', 'busy-reload');
    assert.equal(r.ok, true);
    assert.ok(!r.errors.some(e => /hard limit/.test(e)), JSON.stringify(r.errors));
    assert.ok(r.timings.totalMs < 27000, `total ${r.timings.totalMs}`);
    assert.match(r.couldNotTell.join(' '), /phone screenshot/);
    assert.equal(r.phone, null, 'phone step timed out');
    assert.match(r.couldNotTell.join(' '), /scrolls sideways/);
    const e = evaluate(r, null);
    assert.equal(e.checked.find(c => c.check === 'sideways_scroll').result, "couldn't tell");
    assert.deepEqual(reasons(r), []);
  });

  test('page wider than the phone is sideways_scroll, with how many px', async () => {
    const r = await run('/wide.html', 'wide');
    assert.equal(r.phone.innerWidth, 390);
    assert.ok(r.phone.scrollWidth >= 620, JSON.stringify(r.phone));
    assert.equal(r.phone.sideways, true);
    const f = findings(r, null);
    assert.deepEqual(f.map(x => x.reason), ['sideways_scroll']);
    assert.equal(f[0].evidence.tooWidePx, r.phone.scrollWidth - 390);
  });

  test('wide content clipped by overflow-x: hidden is NOT sideways_scroll', async () => {
    const r = await run('/wide-hidden.html', 'wide-hidden');
    assert.equal(r.phone.sideways, false);
    assert.deepEqual(reasons(r), []);
  });

  test('a wide table inside its own scroller is NOT sideways_scroll', async () => {
    const r = await run('/wide-scroller.html', 'wide-scroller');
    assert.ok(r.phone.scrollWidth - r.phone.innerWidth <= 12, JSON.stringify(r.phone));
    assert.equal(r.phone.sideways, false);
    assert.deepEqual(reasons(r), []);
  });

  test('title and og:image set by script after load: neither default_title nor no_preview', async () => {
    const r = await run('/late-head.html', 'late-head');
    assert.equal(r.title, 'Late Head');
    assert.equal(r.meta.settled, true);
    assert.equal(r.meta.ogImage, '/og.png');
    assert.deepEqual(reasons(r), []);
  });

  test('framework default title (any case, padded) and a blank og:image: default_title and no_preview', async () => {
    const r = await run('/default-title.html', 'default-title');
    assert.equal(r.title, 'vite + react');
    assert.equal(r.meta.ogImage, null, 'blank content does not count');
    assert.equal(r.meta.ogTitle, true);
    const f = findings(r, null);
    assert.deepEqual(f.map(x => x.reason), ['default_title', 'no_preview']);
    assert.equal(f[0].evidence.title, 'vite + react');
    assert.deepEqual(f[1].evidence, { lookedFor: ['og:image', 'twitter:image'], ogTitle: true });
  });

  test('no title at all is default_title; twitter:image alone is a preview', async () => {
    const r = await run('/no-title.html', 'no-title');
    assert.equal(r.title, null);
    assert.equal(r.meta.twitterImage, '/tw.png');
    const f = findings(r, null);
    assert.deepEqual(f.map(x => x.reason), ['default_title']);
    assert.match(f[0].say, /no title at all/);
  });

  test('"Loading…" placeholder does not count as content: still slow', async () => {
    const r = await run('/slow-spinner.html', 'slow-spinner');
    assert.ok(r.firstContentMs > 5900, `firstContentMs ${r.firstContentMs}`);
    assert.deepEqual(reasons(r), ['slow']);
  });

  test('wordy page is too_much_to_read, hidden and off-screen text not counted', async () => {
    const r = await run('/wordy.html', 'wordy');
    assert.equal(r.wordsFirstScreen, 242);
    assert.deepEqual(reasons(r), ['too_much_to_read']);
  });

  test('sign-in-only page is locked_door', async () => {
    const r = await run('/signin.html', 'signin');
    assert.equal(r.door.locked, true);
    assert.ok(r.door.evidence.includes('password field'));
    assert.ok(r.door.evidence.includes('Sign in'));
    assert.deepEqual(reasons(r), ['locked_door']);
  });

  test('sign-in page with "Try the demo" is NOT locked', async () => {
    const r = await run('/signin-demo.html', 'signin-demo');
    assert.equal(r.door.locked, false);
    assert.ok(r.door.waysIn.includes('Try the demo'));
    assert.deepEqual(reasons(r), []);
  });

  test('a bot wall in front of the page is couldn\'t tell, never broken_page', async () => {
    const r = await run('/botwall', 'botwall');
    assert.match(r.notJudged || '', /bot wall/);
    assert.deepEqual(reasons(r), []);
    const e = evaluate(r, null);
    assert.equal(e.checked.find(c => c.check === 'broken_page').result, "couldn't tell");
  });

  test('a host waking a sleeping app (503 "waking up") is slow, not broken_page', async () => {
    const r = await run('/asleep', 'asleep');
    assert.match(r.asleep || '', /waking up/i);
    assert.deepEqual(reasons(r), ['slow']);
    assert.match(findings(r, null)[0].say, /waking up/i);
  });

  test('"Skip the login and explore the demo" is a way in, so NOT locked', async () => {
    const r = await run('/signin-skip.html', 'signin-skip');
    assert.equal(r.door.locked, false, JSON.stringify(r.door));
    assert.deepEqual(reasons(r), []);
  });

  test('an SVG link is read by its real address, not as a dead "[object SVGAnimatedString]"', async () => {
    const r = await run('/svglink.html', 'svglink');
    assert.deepEqual(r.links.dead, []);
    assert.ok(!JSON.stringify(r.links).includes('object'), JSON.stringify(r.links));
  });

  test('links to a host that answers 404 but draws the page in the browser are couldn\'t tell', async () => {
    const r = await run('/spa-links.html', 'spa-links');
    assert.deepEqual(r.links.dead, [], JSON.stringify(r.links));
    assert.equal(r.links.unsure, 3);
    assert.deepEqual(reasons(r), []);
  });

  test('link checks send browser-like headers, so a bot manager does not fake a 404', async () => {
    const r = await run('/browserish-link.html', 'browserish');
    assert.deepEqual(r.links.dead, [], JSON.stringify(r.links));
  });

  test('404 link counts as dead, 403 link does not', async () => {
    const r = await run('/deadlinks.html', 'deadlinks');
    assert.equal(r.links.checked, 3, 'duplicate /missing counted once');
    assert.equal(r.links.dead.length, 1);
    assert.equal(r.links.dead[0].status, 404);
    assert.match(r.links.dead[0].href, /\/missing$/);
    assert.equal(r.links.dead[0].text, 'The paper');
    assert.equal(r.links.unsure, 1, '403 is "couldn\'t tell"');
    assert.deepEqual(reasons(r), ['missing_piece']);
  });

  test('page that says its users are fictional is made_up_user', async () => {
    const r = await run('/madeup.html', 'madeup');
    assert.equal(r.madeUp, 'All customers shown here are fictional and the reviews are sample data.');
    assert.deepEqual(reasons(r), ['made_up_user']);
  });

  test('redirect to localhost is refused even though 127.0.0.1 is allowed', async () => {
    const r = await run('/go-local', 'go-local');
    assert.ok(r.refused, 'refused');
    assert.equal(r.shots.length, 0);
    assert.match(r.couldNotTell.join(' '), /localhost/);
    assert.deepEqual(reasons(r), [], 'a refused page is "couldn\'t tell", not a finding');
  });

  test('redirect to a private address is refused', async () => {
    const r = await run('/go-private', 'go-private');
    assert.ok(r.refused);
    assert.match(r.couldNotTell.join(' '), /10\.0\.0\.1/);
  });

  test('allowed redirect is followed and checked', async () => {
    const r = await run('/go-clean', 'go-clean');
    assert.equal(r.status, 200);
    assert.match(r.finalUrl, /\/clean\.html$/);
  });

  test('more than 5 redirects stops', async () => {
    const r = await run('/loop', 'loop');
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /more than 5 redirects/);
  });

  test('127.0.0.1 is refused when local is not allowed', async () => {
    const r = await visit(fx.base + '/clean.html', { out: path.join(tmp, 'nolocal') });
    assert.ok(r.refused);
    assert.equal(r.shots.length, 0);
  });

  test('IP literals are refused before any browser starts', async () => {
    for (const u of ['http://2130706433/', 'http://0x7f000001/', 'http://0x7f.0.0.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://8.8.8.8/']) {
      const r = await visit(u, { allowLocal: false });
      assert.ok(r.refused, u);
      assert.match(r.refused, /IP address/, u);
    }
  });
});

describe('Sprite hardening, pure parts', () => {
  test('Chromium maps internal names to nothing', () => {
    const rule = LAUNCH_ARGS.find(a => a.startsWith('--host-resolver-rules='));
    assert.ok(rule);
    for (const h of ['sprite.internal', '*.internal', 'localhost']) assert.ok(rule.includes(`MAP ${h} ~NOTFOUND`), h);
  });

  test('blockedHost', () => {
    for (const h of ['sprite.internal', 'http--x.sprite.internal', '_api.internal', 'localhost', 'a.localhost', 'x.flycast', '169.254.169.254', '198.18.0.1', '10.0.0.1', '127.0.0.1', '[::1]', '192.168.1.1', '']) assert.equal(blockedHost(h), true, h);
    for (const h of ['example.com', 'coldexit.fly.dev', 'internal.example.com', '8.8.8.8']) assert.equal(blockedHost(h), false, h);
    assert.equal(blockedHost('127.0.0.1', { allowLocal: true }), false);
    assert.equal(blockedHost('127.0.0.2', { allowLocal: true }), true);
    assert.equal(blockedHost('localhost', { allowLocal: true }), true);
  });

  test('ourSideFailure', () => {
    assert.match(ourSideFailure('400 x-sprite-egress-error: malformed_authority'), /egress proxy/);
    assert.match(ourSideFailure('self-signed certificate in certificate chain', { egress: true }), /certificate/);
    assert.match(ourSideFailure('net::ERR_CERT_AUTHORITY_INVALID', { egress: true }), /certificate/);
    assert.equal(ourSideFailure('net::ERR_CERT_AUTHORITY_INVALID', { egress: false }), null, 'on the Mac a bad certificate is the site\'s');
    assert.equal(ourSideFailure('net::ERR_CONNECTION_REFUSED', { egress: true }), null);
  });
});

describe('link and page rules, pure parts', () => {
  test('a name our resolver cannot find is dead only if DNS says "no such name" (not on a resolver failure)', async () => {
    const link = [{ href: 'http://no-such-host.invalid/', text: 'x' }];
    const servfail = await checkLinks(link, { nameMissing: async () => false });
    assert.equal(servfail.dead.length, 0);
    assert.equal(servfail.unsure, 1);
    const gone = await checkLinks(link, { nameMissing: async () => true });
    assert.equal(gone.dead.length, 1);
    assert.equal((await checkLinks(link)).dead.length, 1, 'a real NXDOMAIN, by default');
  });
  test('placeholder domains are never re-checked in a browser: their 404 stays dead', () => {
    for (const h of ['example.com', 'www.example.org', 'shop.example', 'a.test', 'x.invalid:8080']) assert.equal(reservedHost(h), true, h);
    for (const h of ['hashscan.io', 'examples.com', 'example.com.au', 'mytest.dev']) assert.equal(reservedHost(h), false, h);
  });
  test('bot walls and sleeping-host pages are recognised from their words', () => {
    for (const t of ['Just a moment...', 'Attention Required! | Cloudflare', 'Performing security verification', 'Verify you are human by completing the action below.', 'Enable JavaScript and cookies to continue', 'Vercel Security Checkpoint'])
      assert.ok(findBotWall({ title: t, text: '', words: 10 }), t);
    assert.equal(findBotWall({ title: 'Cookie recipes', text: 'Verify you are human? A story about robots.', words: 400 }), null, 'a long real page is not a wall');
    assert.match(findAsleep({ title: '', text: 'SERVICE WAKING UP ...', words: 8 }), /waking up/i);
    assert.match(findAsleep({ title: '', text: 'This app has gone to sleep due to inactivity. Would you like to wake it back up?', words: 16 }), /gone to sleep/);
    assert.equal(findAsleep({ title: '', text: 'Lofi fell asleep in the ice and is finally awake.', words: 12 }), null);
  });
  test('a skip, guest or explore-the-demo control opens the door even if it names the login', () => {
    const c = [{ kind: 'input', type: 'password', label: '' }, { kind: 'button', label: 'Login' }, { kind: 'button', label: 'Skip the login and explore the demo' }];
    assert.equal(judgeDoor(c, 0).locked, false);
    assert.equal(judgeDoor([{ kind: 'button', label: 'Continue as guest' }, { kind: 'button', label: 'Sign in' }], 0).locked, false);
    assert.equal(judgeDoor([{ kind: 'input', type: 'password', label: '' }, { kind: 'button', label: 'Sign in' }], 0).locked, true);
  });
});
