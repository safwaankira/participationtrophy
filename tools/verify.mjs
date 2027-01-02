// Checks a deployed shop through its URL, the way a visitor and a judge would.
//   npm run verify -- --url https://example.sprites.app [--token-free]
// Uses only fetch and the judge's own Playwright. Sends no credentials. Writes proof/verify.json
// and one screenshot per viewport to proof/ (git-ignored). Exit code 1 if any check FAILS;
// a SKIPPED check is reported as skipped, never as passed.
// --token-free: the URL must open with no credentials at all; a sign-in redirect is a failure.
//   Without it, a sign-in redirect (private URL) skips the remaining checks.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '../judge/node_modules/playwright/index.mjs';
import { visit } from '../judge/visit.mjs';
import { findings, cleanLine } from '../src/verdict.mjs';

const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const base = (opt('--url') || '').replace(/\/+$/, '');
const tokenFree = args.includes('--token-free');
if (!/^https?:\/\/[^/]+$/.test(base)) { console.error('usage: npm run verify -- --url https://host [--token-free]'); process.exit(2); }
const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base);
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'proof');
fs.mkdirSync(out, { recursive: true });

const checks = [];
const record = (name, result, detail = {}) => { checks.push({ name, result, ...detail }); console.log(`${result.padEnd(7)} ${name}${detail.why ? ` (${detail.why})` : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = (p, init = {}) => fetch(base + p, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...init });
const VIEWS = [[1280, 800], [1470, 717], [390, 844]];

async function main() {
  // 1. The page answers without credentials.
  const home = await get('/');
  const loc = home.headers.get('location') || '';
  if (home.status >= 300 && home.status < 400 && /sprites\.dev\/auth|\/auth\//.test(loc)) {
    const why = 'the URL asks for a sign-in (private)';
    if (tokenFree) return record('page opens with no credentials', 'FAIL', { why });
    record('page opens with no credentials', 'SKIPPED', { why });
    return record('all other checks', 'SKIPPED', { why: 'the URL is private; run again once it is public' });
  }
  await home.arrayBuffer();
  record('page answers 200', home.status === 200 ? 'PASS' : 'FAIL', { status: home.status });

  const browser = await chromium.launch({ headless: true });
  try {
    // 2. First shelf trophy visible, measured from navigation start.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(base + '/', { waitUntil: 'commit' });
      let ms = null;
      try {
        await page.waitForFunction(() => { const i = document.querySelector('.trophy img'); if (!i || !i.complete || !i.naturalWidth) return false; const r = i.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; }, null, { timeout: 10000 });
        ms = Math.round(await page.evaluate(() => performance.now()));
      } catch { /* not visible within 10 s */ }
      record('first shelf trophy visible under 2.5 s', ms !== null && ms < 2500 ? 'PASS' : 'FAIL', { ms });
      await page.close();
    }

    // 3. "Judge a sample" reaches #result with no console errors, at three sizes.
    const sample = await get('/api/sample');
    const hasSample = sample.status === 200; await sample.arrayBuffer();
    for (const [w, h] of VIEWS) {
      const page = await browser.newPage({ viewport: { width: w, height: h } });
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
      page.on('pageerror', e => errors.push(String(e.message).slice(0, 160)));
      await page.goto(base + '/', { waitUntil: 'load' });
      const name = `sample at ${w}x${h}`;
      if (!hasSample) {
        record(name, 'SKIPPED', { why: `no data/sample.json on the shop (/api/sample answered ${sample.status})` });
      } else {
        let ok = false;
        try { await page.click('#sample'); await page.waitForSelector('#result', { state: 'visible', timeout: 15000 }); ok = true; } catch { /* reported below */ }
        await sleep(300);
        record(name, ok && !errors.length ? 'PASS' : 'FAIL', { reachedResult: ok, consoleErrors: errors });
      }
      await page.screenshot({ path: path.join(out, `verify-${w}x${h}.png`) });
      await page.close();
    }

    // 3b. A passed project reads as good news, and "couldn't tell" is never counted as passed.
    //     The shop's answers are stood in for here; only the page is under test.
    const CHECKS = ['broken_page', 'locked_door', 'slow', 'too_much_to_read', 'missing_piece', 'made_up_user', 'sideways_scroll', 'default_title', 'no_preview'];
    for (const [w, h] of VIEWS) for (const unsure of [0, 1]) {
      const page = await browser.newPage({ viewport: { width: w, height: h } });
      await page.route('**/api/inspect', r => r.fulfill({ status: 202, json: { id: 'x' } }));
      await page.route('**/api/inspect/x', r => r.fulfill({ json: { state: 'done', url: 'https://a.example', title: 'Example', trophy: null, clerk: cleanLine(0), steps: [], shots: [], also: [], couldNotTell: [],
        checked: CHECKS.map((check, i) => ({ check, result: i === 4 && unsure ? "couldn't tell" : 'passed' })) } }));
      await page.goto(base + '/', { waitUntil: 'load' });
      await page.fill('#url', 'https://a.example'); await page.click('.go');
      let text = '', lines = 0;
      try { await page.waitForSelector('#result', { timeout: 10000 }); text = await page.innerText('#result'); await page.click('.passed summary'); lines = await page.locator('.passed li:visible').count(); } catch { /* reported below */ }
      const ok = unsure ? /Nothing wrong found/.test(text) && /8 checks passed, 1 it couldn't tell/.test(text) && lines === 8
        : /You passed/.test(text) && /See the 9 checks you passed/.test(text) && lines === 9;
      record(`passed project at ${w}x${h}${unsure ? ', one check unsure' : ''}`, ok ? 'PASS' : 'FAIL', { lines });
      await sleep(600);
      await page.screenshot({ path: path.join(out, `passed-${unsure}-${w}x${h}.png`) });
      await page.close();
    }
  } finally { await browser.close(); }

  // 4. One live inspection ends in done with two photos.
  {
    const t0 = Date.now();
    const r = await get('/api/inspect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com' }) });
    const b = await r.json().catch(() => ({}));
    let j = null;
    if (r.status === 202) for (let i = 0; i < 240; i++) { await sleep(500); j = await (await get(`/api/inspect/${b.id}`)).json(); if (j.state === 'done' || j.state === 'failed') break; }
    const ok = j?.state === 'done' && j.shots?.length === 2;
    record('live inspection of https://example.com is done with 2 photos', ok ? 'PASS' : 'FAIL', { post: r.status, state: j?.state ?? null, shots: j?.shots?.length ?? 0, ms: Date.now() - t0, why: ok ? undefined : (j?.message || b.message) });
  }

  // 5. A refused address answers 400.
  {
    const r = await get('/api/inspect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://169.254.169.254/' }) });
    await r.arrayBuffer();
    record('a refused address answers 400', r.status === 400 ? 'PASS' : 'FAIL', { status: r.status });
  }

  // 6. Every judge hired was let go (allow 20 s for the last one).
  {
    let p = null;
    for (let i = 0; i < 21; i++) { p = await (await get('/api/proof')).json(); if (p.judgesHired === p.judgesLetGo) break; await sleep(1000); }
    record('judges hired equals judges let go', p && p.judgesHired === p.judgesLetGo ? 'PASS' : 'FAIL', { judgesHired: p?.judgesHired, judgesLetGo: p?.judgesLetGo });
  }

  // 7. Dogfood: our own judge looks at our page. Any finding is printed.
  {
    const page = await visit(base + '/', { allowLocal: local, out: path.join(out, 'dogfood') });
    const list = page.refused || page.status === null ? null : findings(page, null);
    if (!list) record('our own judge finds nothing on our page', 'FAIL', { why: page.refused || (page.errors || []).join('; ').slice(0, 160) });
    else {
      record('our own judge finds nothing on our page', list.length ? 'FAIL' : 'PASS', { findings: list.map(f => ({ reason: f.reason, say: f.say })), couldNotTell: page.couldNotTell });
      for (const f of list) console.log(`        ${f.reason}: ${f.say}`);
      for (const c of page.couldNotTell || []) console.log(`        couldn't tell: ${c}`);
    }
  }
}

try { await main(); } catch (e) { record('verify run', 'FAIL', { why: String(e.message || e).slice(0, 200) }); }
const summary = { url: base, at: new Date().toISOString(), tokenFree, pass: checks.filter(c => c.result === 'PASS').length, fail: checks.filter(c => c.result === 'FAIL').length, skipped: checks.filter(c => c.result === 'SKIPPED').length, checks };
fs.writeFileSync(path.join(out, 'verify.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(`\n${summary.pass} passed, ${summary.fail} failed, ${summary.skipped} skipped -> proof/verify.json`);
process.exit(summary.fail ? 1 : 0);
