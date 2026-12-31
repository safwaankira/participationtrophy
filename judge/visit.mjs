#!/usr/bin/env node
// The cold judge: loads one page like an impatient stranger and reports what it saw.
// CLI: node judge/visit.mjs <url> --out <dir>
// stdout: one JSON object at the end. stderr: one JSON line per step.
// It never clicks, types or submits. It only loads pages.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkUrl, checkUrlSyntax, checkHost, safeRequest, USER_AGENT, MAX_REDIRECTS } from './urlcheck.mjs';
import { findMadeUp } from './textcheck.mjs';

export const LIMITS = {
  totalMs: 30000,       // hard limit for the whole visit
  responseMs: 20000,    // no response by then = broken
  emptyMs: 10000,       // still empty by then = broken
  shotFallbackMs: 3000, // desktop shot at first content + 500 ms, or at 3 s
  pollMs: 100,
  linkTimeoutMs: 5000,
  linkConcurrency: 5,
  maxLinks: 15,
  firstContentWords: 20,
  settleMs: 1500,       // a page under 20 words that stops changing for this long has shown all it will
  mediaW: 200, mediaH: 150,
};

const VIEW = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

// Runs in the page. Defines window.__pt helpers and records the first useful-content moment.
const PAGE_SCRIPT = `(() => {
  if (window.top !== window || window.__pt) return;
  const MIN_WORDS = __MIN_WORDS__, MW = __MW__, MH = __MH__;
  const isWord = w => /[\\p{L}\\p{N}]/u.test(w);
  const vis = el => {
    if (!el || !el.checkVisibility) return false;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return false;
    const cs = getComputedStyle(el);
    if (parseFloat(cs.fontSize) < 4) return false;
    if (cs.color === 'rgba(0, 0, 0, 0)' && !cs.webkitTextStroke) return false;
    return true;
  };
  const inView = r => r.width >= 2 && r.height >= 2 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const CONTROL = 'a,button,label,select,option,textarea,nav,form,[role=button],[role=navigation],[role=link]';
  function measure() {
    let words = 0, contentWords = 0;
    const b = document.body;
    if (b) {
      const tw = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let n;
      while ((n = tw.nextNode())) {
        const t = n.nodeValue;
        if (!t || !/\\S/.test(t)) continue;
        const p = n.parentElement;
        if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(p.tagName) || !vis(p)) continue;
        range.selectNodeContents(n);
        const rects = [...range.getClientRects()].filter(r => r.width >= 2 && r.height >= 2);
        if (!rects.length || !rects.some(inView)) continue;
        let c = 0;
        if (rects.every(r => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth)) {
          c = (t.match(/\\S+/g) || []).filter(isWord).length;
        } else {
          const re = /\\S+/g; let m;
          while ((m = re.exec(t))) {
            if (!isWord(m[0])) continue;
            range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
            const r = range.getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            if (r.width > 0 && cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight) c++;
          }
        }
        words += c;
        if (!p.closest(CONTROL)) contentWords += c;
      }
    }
    let media = null;
    for (const el of document.querySelectorAll('img,canvas,video,svg,picture,iframe')) {
      if (el.tagName === 'IMG' && !(el.complete && el.naturalWidth > 0)) continue;
      if (el.tagName === 'VIDEO' && !(el.readyState >= 2 || el.poster)) continue;
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      if (w >= MW && h >= MH) { media = el.tagName.toLowerCase() + ' ' + Math.round(w) + 'x' + Math.round(h); break; }
    }
    return { words, contentWords, media };
  }
  function controls() {
    const out = [];
    for (const el of document.querySelectorAll('a[href],button,[role=button],[role=link],input,textarea,select')) {
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue;
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (!inView(r)) continue;
      const kind = el.tagName === 'A' || el.getAttribute('role') === 'link' ? 'link'
        : (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || (el.tagName === 'INPUT' && /^(submit|button|reset|image)$/.test(el.type))) ? 'button' : 'input';
      const img = el.querySelector && el.querySelector('img[alt]');
      const label = (el.getAttribute('aria-label') || (kind !== 'input' ? el.innerText : '') || (kind === 'button' ? el.value : '') ||
        el.placeholder || el.title || (img && img.alt) || (el.labels && el.labels[0] && el.labels[0].innerText) || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
      const form = el.form || el.closest('form');
      out.push({ kind, type: el.type || '', label, name: (el.name || el.id || '').slice(0, 40),
        autocomplete: el.getAttribute('autocomplete') || '',
        formHasPassword: !!(form && form.querySelector('input[type=password]')) });
    }
    return out;
  }
  function links(max) {
    const seen = new Set(), out = [];
    for (const a of document.querySelectorAll('a[href]')) {
      let u; try { u = new URL(a.href, location.href); } catch { continue; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      u.hash = '';
      if (seen.has(u.href)) continue;
      seen.add(u.href);
      out.push({ href: u.href, text: (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\\s+/g, ' ').trim().slice(0, 80) });
      if (out.length >= max) break;
    }
    return out;
  }
  window.__pt = { first: null, firstWhat: null, firstAny: null, sig: '', changed: Date.now(), words: 0, measure, controls, links };
  const tick = () => {
    const pt = window.__pt;
    if (pt.first !== null) return;
    try {
      const m = measure();
      const nc = controls().length;
      const now = Date.now();
      const sig = m.words + '/' + nc + '/' + (m.media || '');
      if (sig !== pt.sig) { pt.sig = sig; pt.changed = now; }
      pt.words = m.words; pt.nc = nc;
      if (pt.firstAny === null && (m.words > 0 || nc > 0 || m.media)) pt.firstAny = now;
      if (m.words >= MIN_WORDS || m.media) { pt.first = now; pt.firstWhat = m.media || (m.words + ' words'); }
    } catch {}
  };
  setInterval(tick, 100);
  document.addEventListener('DOMContentLoaded', tick);
})();`;

const LOCK_WORDS = /\b(sign[ -]?in|log[ -]?in|login|sign[ -]?up|connect(?: your)? wallet|request (?:an? )?(?:invite|access)|get early access|join (?:the )?(?:wait ?list|beta)|waitlist|wait list|enter password|authenticate|members only|invite only)\b/i;
const OPEN_WORDS = /\b(demo|try|start|play|example|examples|watch|explore|preview|guest|sample|browse|open app|launch app|get started|see it|view)\b/i;

/** Decide locked_door from the first-screen controls. Pure, exported for tests. */
export function judgeDoor(controls, contentWords) {
  const evidence = [];
  const pw = controls.find(c => c.kind === 'input' && c.type === 'password');
  if (pw) evidence.push('password field');
  for (const c of controls) {
    if (c.kind === 'input') continue;
    const m = LOCK_WORDS.exec(c.label);
    if (m) evidence.push(c.label);
  }
  const ways = [];
  for (const c of controls) {
    if (c.kind !== 'input' && OPEN_WORDS.test(c.label) && !LOCK_WORDS.test(c.label)) ways.push(c.label);
    if (c.kind === 'input' && /^(text|search|url|)$/.test(c.type) && c.type !== 'hidden' && !c.formHasPassword &&
        !/e-?mail|user|login|phone|password|name/i.test(`${c.label} ${c.name} ${c.autocomplete}`)) ways.push(`text input "${c.label || c.name}"`);
  }
  if (contentWords >= 60) ways.push(`${contentWords} words of content`);
  const locked = evidence.length > 0 && ways.length === 0;
  return { locked, evidence: uniq(evidence).slice(0, 6), waysIn: uniq(ways).slice(0, 6) };
}

const uniq = a => [...new Set(a)];

/** Classify one link answer. dead | ok | unsure */
export function classifyLink(r) {
  if (r.status === 404 || r.status === 410) return 'dead';
  if (r.status === null && r.code === 'ENOTFOUND') return 'dead';
  if (r.status !== null && r.status < 400) return 'ok';
  return 'unsure';
}

export async function checkLinks(list, { allowLocal = false, deadline = Infinity, timeoutMs = LIMITS.linkTimeoutMs, concurrency = LIMITS.linkConcurrency } = {}) {
  const dead = [], unsure = [], ok = [];
  let i = 0;
  async function one(link) {
    const left = () => deadline - Date.now();
    if (left() < 500) return { ...link, verdict: 'unsure', why: 'out of time' };
    let r = await safeRequest(link.href, { method: 'HEAD', timeoutMs: Math.min(timeoutMs, left()), allowLocal });
    if (!(r.status !== null && r.status < 400) && r.code !== 'ENOTFOUND' && r.code !== 'REFUSED' && left() > 500) {
      r = await safeRequest(link.href, { method: 'GET', timeoutMs: Math.min(timeoutMs, left()), allowLocal });
    }
    const v = r.code === 'REFUSED' ? 'unsure' : classifyLink(r);
    return { ...link, verdict: v, status: r.status ?? r.code ?? r.error, why: r.error };
  }
  async function worker() {
    while (i < list.length) {
      const link = list[i++];
      const r = await one(link);
      if (r.verdict === 'dead') dead.push({ href: r.href, text: r.text, status: r.status });
      else if (r.verdict === 'unsure') unsure.push({ href: r.href, text: r.text, status: r.status });
      else ok.push(r.href);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return { checked: list.length, dead, unsure: unsure.length, unsureList: unsure };
}

/**
 * Visit one URL. opts: {out, allowLocal, onStep, limits}
 * Always resolves with a result object, never rejects.
 */
export async function visit(input, opts = {}) {
  const L = { ...LIMITS, ...(opts.limits || {}) };
  const allowLocal = !!opts.allowLocal;
  const t0 = Date.now();
  const deadline = t0 + L.totalMs - 1200;
  const out = opts.out || null;
  const steps = [];
  const step = (name, ok, extra = {}) => {
    const s = { t: Date.now() - t0, step: name, ok, ...extra };
    steps.push(s);
    if (opts.onStep) opts.onStep(s);
  };
  const result = {
    url: String(input), finalUrl: null, ok: false, status: null, title: null,
    firstContentMs: null, firstContent: null, wordsFirstScreen: null, emptyAt10s: null,
    door: { locked: false, evidence: [], waysIn: [] },
    links: { checked: 0, dead: [], unsure: 0 },
    madeUp: null, text: '', shots: [], timings: {}, errors: [], couldNotTell: [], refused: null,
  };

  let browser = null;
  let finished = false;
  const work = (async () => {
    // 1. URL rules before anything is loaded.
    const c = await checkUrl(input, { allowLocal });
    if (!c.ok) {
      if (c.code === 'ENOTFOUND') { result.errors.push('the address does not resolve'); step('urlcheck', false, { why: 'DNS not found' }); }
      else { result.refused = c.reason; result.couldNotTell.push(`not visited: ${c.reason}`); step('urlcheck', false, { why: c.reason }); }
      return;
    }
    step('urlcheck', true);
    if (out) await fs.mkdir(out, { recursive: true });

    browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-features=MediaRouter,DialMediaRouteProvider'] });
    const context = await browser.newContext({
      viewport: VIEW, locale: 'en-US', userAgent: USER_AGENT, acceptDownloads: false,
      permissions: [], serviceWorkers: 'block', javaScriptEnabled: true,
    });
    await context.addInitScript({ content: PAGE_SCRIPT.replace('__MIN_WORDS__', L.firstContentWords).replace('__MW__', L.mediaW).replace('__MH__', L.mediaH) });
    step('launch', true);

    const hostCache = new Map();
    const hostOk = host => {
      if (!hostCache.has(host)) hostCache.set(host, checkHost(host, { allowLocal }).then(r => r.ok));
      return hostCache.get(host);
    };
    const urlOk = async u => { const s = checkUrlSyntax(u, { allowLocal }); return s.ok && hostOk(s.url.hostname); };
    let blockedCount = 0;
    let pendingRedirect = null;
    let mainPage = null;

    // Every request goes through here. Redirects are walked by hand so each hop is checked.
    await context.route('**/*', async (route, request) => {
      try {
        if (!(await urlOk(request.url()))) { blockedCount++; return route.abort('blockedbyclient'); }
        const isMainNav = request.isNavigationRequest() && mainPage && request.frame() === mainPage.mainFrame();
        let url = request.url();
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          const resp = await route.fetch({ url, maxRedirects: 0, timeout: 15000 });
          const st = resp.status();
          const loc = resp.headers()['location'];
          if (st >= 300 && st < 400 && loc) {
            const next = new URL(loc, url).href;
            if (!(await urlOk(next))) { blockedCount++; if (isMainNav) pendingRedirect = { refused: next }; return route.abort('blockedbyclient'); }
            if (isMainNav) { pendingRedirect = { next, status: st }; return route.abort('aborted'); }
            url = next; continue;
          }
          return route.fulfill({ response: resp });
        }
        return route.abort('failed');
      } catch (e) {
        try { await route.abort('failed'); } catch {}
      }
    });
    await context.routeWebSocket(/.*/, async ws => {
      if (await urlOk(ws.url().replace(/^ws/, 'http'))) ws.connectToServer(); else ws.close();
    });

    const page = await context.newPage();
    mainPage = page;
    context.on('page', p => { if (p !== page) p.close().catch(() => {}); });
    page.on('dialog', d => d.dismiss().catch(() => {}));
    page.on('download', d => d.cancel().catch(() => {}));
    page.on('pageerror', () => {});

    // 2. Navigate, following redirects one checked hop at a time.
    const navStart = Date.now();
    let target = c.url.href, resp = null, hops = 0;
    for (;;) {
      pendingRedirect = null;
      try {
        resp = await page.goto(target, { waitUntil: 'commit', timeout: Math.max(1000, Math.min(L.responseMs - (Date.now() - navStart), deadline - Date.now())) });
      } catch (e) {
        if (pendingRedirect && pendingRedirect.next) {
          if (++hops > MAX_REDIRECTS) { result.errors.push('more than 5 redirects'); step('navigate', false, { why: 'too many redirects' }); return; }
          target = pendingRedirect.next; continue;
        }
        if (pendingRedirect && pendingRedirect.refused) {
          result.refused = `redirect to a refused address`;
          result.couldNotTell.push(`not visited: redirected to ${short(pendingRedirect.refused)}, which the URL rules refuse`);
          step('navigate', false, { why: 'redirect refused' }); return;
        }
        const msg = String(e.message || e);
        if (/Timeout/i.test(msg)) result.errors.push(`no response in ${Math.round(L.responseMs / 1000)} s`);
        else if (/ERR_NAME_NOT_RESOLVED/.test(msg)) result.errors.push('the address does not resolve');
        else result.errors.push(`could not load: ${msg.split('\n')[0].slice(0, 120)}`);
        step('navigate', false, { why: result.errors.at(-1) });
        return;
      }
      break;
    }
    result.status = resp ? resp.status() : null;
    result.finalUrl = page.url();
    result.timings.responseMs = Date.now() - navStart;
    step('navigate', true, { status: result.status, redirects: hops });

    // 3. Poll for first useful content; take the desktop shot at first content + 500 ms or at 3 s.
    const readPt = () => page.evaluate(settle => {
      const p = window.__pt; if (!p) return null;
      // A small page that has finished loading and stopped changing counts from its first visible moment.
      if (p.first === null && p.firstAny !== null && document.readyState === 'complete' && Date.now() - p.changed >= settle &&
          (p.nc > 0 || p.words >= 5) && !/\b(loading|please wait|one moment|just a moment)\b/i.test((document.body && document.body.innerText) || '')) {
        p.first = p.firstAny; p.firstWhat = p.words + ' words, settled below the 20-word mark';
      }
      return { first: p.first, what: p.firstWhat };
    }, L.settleMs).catch(() => null);
    let first = null, shot1 = false;
    const shoot = async (name, ok) => {
      if (!out) return;
      const file = path.join(out, name);
      try { await page.screenshot({ path: file, type: 'jpeg', quality: 70, timeout: 5000 }); result.shots.push(file); step(`shot_${name.replace('.jpg', '')}`, ok); }
      catch (e) { result.errors.push(`screenshot ${name}: ${String(e.message).split('\n')[0].slice(0, 80)}`); }
    };
    while (Date.now() - navStart < L.emptyMs && Date.now() < deadline) {
      const pt = await readPt();
      if (pt && pt.first !== null && first === null) {
        first = pt.first;
        result.firstContentMs = Math.max(0, first - navStart);
        result.firstContent = pt.what;
        step('first_content', true, { ms: result.firstContentMs });
      }
      const since = Date.now() - navStart;
      if (!shot1 && ((first !== null && Date.now() >= first + 500) || since >= L.shotFallbackMs)) { shot1 = true; await shoot('desktop.jpg', true); }
      if (first !== null && shot1 && Date.now() >= first + 500) break;
      await sleep(L.pollMs);
    }
    if (first === null) {
      const pt = await readPt();
      if (pt && pt.first !== null) { first = pt.first; result.firstContentMs = Math.max(0, first - navStart); result.firstContent = pt.what; }
    }
    result.emptyAt10s = first === null || first - navStart > L.emptyMs;
    if (result.emptyAt10s) { result.firstContentMs = null; step('first_content', false, { why: `nothing useful by ${L.emptyMs / 1000} s` }); }
    if (!shot1) await shoot('desktop.jpg', !result.emptyAt10s);
    result.timings.firstContentMs = result.firstContentMs;

    // 4. Read the first screen as it is now.
    let snap = null;
    try {
      snap = await page.evaluate(max => {
        const pt = window.__pt; if (!pt) return null;
        const m = pt.measure();
        return { m, controls: pt.controls(), links: pt.links(max), title: document.title, text: (document.body && document.body.innerText) || '' };
      }, L.maxLinks);
    } catch (e) { result.errors.push(`read page: ${String(e.message).split('\n')[0].slice(0, 100)}`); }
    if (snap) {
      result.title = (snap.title || '').trim().slice(0, 200) || null;
      result.wordsFirstScreen = snap.m.words;
      result.contentWordsFirstScreen = snap.m.contentWords;
      result.door = judgeDoor(snap.controls, snap.m.contentWords);
      result.controlsFirstScreen = snap.controls.length;
      const mu = findMadeUp(snap.text);
      result.madeUp = mu ? mu.quote : null;
      result.text = snap.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);
      step('first_screen', true, { words: result.wordsFirstScreen, locked: result.door.locked });
    } else {
      result.couldNotTell.push('could not read the first screen');
    }
    result.ok = result.status !== null && result.status < 400 && !result.emptyAt10s;

    // 5. Links (node side, pinned DNS) in parallel with the phone shot.
    const linkList = snap ? snap.links : [];
    const linksP = checkLinks(linkList, { allowLocal, deadline, timeoutMs: L.linkTimeoutMs, concurrency: L.linkConcurrency })
      .then(r => { result.links = { checked: r.checked, dead: r.dead, unsure: r.unsure }; result.linksUnsure = r.unsureList; step('links', true, { checked: r.checked, dead: r.dead.length, unsure: r.unsure }); });
    const phoneP = (async () => {
      if (Date.now() > deadline - 3000) { result.couldNotTell.push('no phone screenshot: out of time'); return; }
      const ps = Date.now();
      try {
        await page.setViewportSize(PHONE);
        await page.reload({ waitUntil: 'load', timeout: Math.max(1000, Math.min(8000, deadline - Date.now() - 2000)) }).catch(() => {});
        while (Date.now() - ps < 6000 && Date.now() < deadline - 1500) {
          const pt = await readPt();
          if (pt && pt.first !== null && Date.now() >= pt.first + 500) break;
          await sleep(L.pollMs);
        }
        await shoot('phone.jpg', true);
      } catch (e) { result.errors.push(`phone shot: ${String(e.message).split('\n')[0].slice(0, 80)}`); }
    })();
    await Promise.all([linksP, phoneP]);
    if (result.links.unsure) result.couldNotTell.push(`${result.links.unsure} of ${result.links.checked} links: couldn't tell`);
    if (blockedCount) result.blockedRequests = blockedCount;
  })().catch(e => { result.errors.push(`judge error: ${String(e.message || e).split('\n')[0].slice(0, 160)}`); });

  let timer;
  const limit = new Promise(r => { timer = setTimeout(() => { if (!finished) { result.errors.push(`hard limit ${L.totalMs / 1000} s reached`); } r(); }, L.totalMs - 400); });
  await Promise.race([work, limit]);
  finished = true;
  clearTimeout(timer);
  result.timings.totalMs = Date.now() - t0;
  result.timings.steps = steps;
  if (browser) await Promise.race([browser.close().catch(() => {}), sleep(1500)]);
  step('done', result.ok);
  return result;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const short = u => String(u).slice(0, 80);

// ---- CLI ----
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const url = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out');
  const oi = args.indexOf('--out');
  const out = oi >= 0 ? args[oi + 1] : null;
  const allowLocal = process.env.JUDGE_ALLOW_LOCAL === '1';
  const emit = r => { process.stdout.write(JSON.stringify(r) + '\n'); };
  if (!url) {
    emit({ url: null, ok: false, errors: ['usage: node judge/visit.mjs <url> --out <dir>'], couldNotTell: [] });
    process.exit(2);
  }
  // Belt and braces: whatever happens, print JSON before 30 s.
  let printed = false;
  const hard = setTimeout(() => {
    if (printed) return;
    printed = true;
    emit({ url, ok: false, errors: ['hard limit 30 s reached'], couldNotTell: [] });
    process.exit(1);
  }, LIMITS.totalMs + 500);
  const r = await visit(url, { out, allowLocal, onStep: s => process.stderr.write(JSON.stringify({ t: s.t, step: s.step, ok: s.ok }) + '\n') });
  if (!printed) { printed = true; clearTimeout(hard); emit(r); }
  process.exit(0);
}
