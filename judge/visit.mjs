#!/usr/bin/env node
// The cold judge: loads one page like an impatient stranger and reports what it saw.
// CLI: node judge/visit.mjs <url> --out <dir>
// stdout: one JSON object at the end. stderr: one JSON line per step.
// Exit codes: 0 = a result was printed (whatever it found), 1 = hard limit or judge error, 2 = usage.
// It never clicks, types or submits. It only loads pages.
// The CLI has no switch for local addresses: only code (the tests) can pass allowLocal.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import dns from 'node:dns/promises';
import os from 'node:os';
import tls from 'node:tls';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkUrl, checkUrlSyntax, checkHost, safeRequest, isPublicAddress, USER_AGENT, MAX_REDIRECTS } from './urlcheck.mjs';
import { findMadeUp } from './textcheck.mjs';

// ---- Inside a Sprite: the egress proxy re-signs HTTPS with a per-fork CA ----
export const EGRESS_CA = '/.fly/run/egress/egress-ca.pem';
export const NSS_NICK = 'sprite-egress';
let baseCAs = null;

/**
 * If the Sprite egress CA exists, trust it: import it into Chromium's NSS store
 * (create the db once, delete then add) and add it to Node's default CAs, because
 * route.fetch and the link checks do their TLS in Node. Certificate checks are never turned off.
 * Returns {active:false} (no CA: the Mac), {active:true} or {active:true, error}.
 */
export function prepareTrust({ caPath = EGRESS_CA, certutil = 'certutil', nssDir = path.join(os.homedir(), '.pki', 'nssdb'), run = spawnSync } = {}) {
  if (!existsSync(caPath)) return { active: false };
  const db = `sql:${nssDir}`;
  const cu = args => {
    const r = run(certutil, args, { encoding: 'utf8', timeout: 15000 });
    if (r.error && r.error.code === 'ENOENT') throw new Error('certutil is missing (install libnss3-tools), so the Sprite egress certificate could not be trusted');
    if (r.error) throw new Error(`certutil failed: ${r.error.message}`);
    return r;
  };
  try {
    if (!existsSync(path.join(nssDir, 'cert9.db'))) {
      mkdirSync(nssDir, { recursive: true });
      const n = cu(['-d', db, '-N', '--empty-password']);
      if (n.status !== 0) throw new Error(`certutil could not create the certificate store: ${String(n.stderr).trim().slice(0, 100)}`);
    }
    cu(['-d', db, '-D', '-n', NSS_NICK]); // fails harmlessly when absent
    const a = cu(['-d', db, '-A', '-t', 'C,,', '-n', NSS_NICK, '-i', caPath]);
    if (a.status !== 0) throw new Error(`certutil could not add the Sprite egress certificate: ${String(a.stderr).trim().slice(0, 100)}`);
    baseCAs ??= tls.getCACertificates('default');
    tls.setDefaultCACertificates([...baseCAs, readFileSync(caPath, 'utf8')]);
    return { active: true };
  } catch (e) {
    return { active: true, error: String(e.message || e) };
  }
}

// Chromium never resolves these itself (all page requests are also fetched and checked in Node).
export const LAUNCH_ARGS = [
  '--disable-dev-shm-usage', '--no-first-run', '--disable-features=MediaRouter,DialMediaRouteProvider',
  '--host-resolver-rules=MAP sprite.internal ~NOTFOUND, MAP *.internal ~NOTFOUND, MAP localhost ~NOTFOUND',
];

/** Fast name check used before anything else in the route: internal names and non-public IP literals. */
export function blockedHost(hostname, { allowLocal = false } = {}) {
  let h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (allowLocal && h === '127.0.0.1') return false;
  if (!h) return true;
  if (/(^|\.)internal$|(^|\.)localhost$|(^|\.)flycast$/.test(h)) return true;
  if (net.isIP(h)) return !isPublicAddress(h);
  return false;
}

/**
 * A load that failed for a reason on our side is "couldn't tell", not broken_page.
 * Returns a reason string for "couldn't tell", or null when the site itself failed.
 */
export function ourSideFailure(message, { egress = false } = {}) {
  const m = String(message || '');
  if (/x-sprite-egress-error|malformed_authority|egress proxy/i.test(m)) return 'the Sprite egress proxy refused the request';
  if (egress && /cert|ssl|tls|issuer|self[- ]signed|UNABLE_TO_VERIFY|ERR_CERT|SEC_ERROR/i.test(m)) return "certificate problem on the judge's side (Sprite egress CA)";
  return null;
}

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
  slowMs: 5000,         // first content later than this triggers one more load in a fresh context
  settleMs: 1500,       // a page under 20 words that stops changing for this long has shown all it will
  mediaW: 200, mediaH: 150,
};

const VIEW = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

// Runs in the page. Defines window.__pt helpers and records the first useful-content moment.
const PAGE_SCRIPT = `(() => {
  if (window.top !== window || window.__pt) return;
  const MIN_WORDS = __MIN_WORDS__, MW = __MW__, MH = __MH__, SETTLE = __SETTLE__;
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
      // An SVG <a> has an SVGAnimatedString href, not a string.
      const raw = typeof a.href === 'string' ? a.href : ((a.href && a.href.baseVal) || a.getAttribute('href') || '');
      let u; try { u = new URL(raw, location.href); } catch { continue; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      u.hash = '';
      if (seen.has(u.href)) continue;
      seen.add(u.href);
      out.push({ href: u.href, text: (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\\s+/g, ' ').trim().slice(0, 80) });
      if (out.length >= max) break;
    }
    return out;
  }
  // Title and share-preview tags. settled: loaded and quiet for SETTLE ms, so late script changes are in.
  function head() {
    const meta = keys => { for (const el of document.querySelectorAll('meta')) {
      const k = (el.getAttribute('property') || el.getAttribute('name') || '').trim().toLowerCase();
      const c = (el.getAttribute('content') || '').trim();
      if (keys.includes(k) && c) return c.slice(0, 300);
    } return null; };
    const pt = window.__pt;
    return { title: document.title || '', ogImage: meta(['og:image']), twitterImage: meta(['twitter:image']), ogTitle: !!meta(['og:title']),
      settled: document.readyState === 'complete' && pt.loadedAt !== null && Date.now() - pt.loadedAt >= SETTLE };
  }
  // Phone view: can the document really be scrolled sideways? Restores scrollLeft afterwards.
  function sideways() {
    const se = document.scrollingElement || document.documentElement;
    const sw = se.scrollWidth, iw = innerWidth;
    const clipped = [document.documentElement, document.body].some(e => e && /^(hidden|clip)$/.test(getComputedStyle(e).overflowX));
    let moves = false;
    if (sw - iw > 12 && !clipped) { const before = se.scrollLeft; se.scrollLeft = before + 40; moves = se.scrollLeft !== before; se.scrollLeft = before; }
    return { scrollWidth: sw, innerWidth: iw, sideways: sw - iw > 12 && !clipped && moves };
  }
  window.__pt = { first: null, firstWhat: null, firstAny: null, sig: '', changed: Date.now(), words: 0, loadedAt: null, measure, controls, links, head, sideways };
  addEventListener('load', () => { window.__pt.loadedAt = Date.now(); });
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
// A control that names the login only to skip it is a way in.
const SKIP_WORDS = /\b(skip (?:the )?(?:log[ -]?in|sign[ -]?in|sign[ -]?up|registration)|continue as (?:a )?guest|without (?:an )?account|explore the demo)\b/i;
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
    if (c.kind !== 'input' && ((OPEN_WORDS.test(c.label) && !LOCK_WORDS.test(c.label)) || SKIP_WORDS.test(c.label))) ways.push(c.label);
    if (c.kind === 'input' && /^(text|search|url|)$/.test(c.type) && c.type !== 'hidden' && !c.formHasPassword &&
        !/e-?mail|user|login|phone|password|name/i.test(`${c.label} ${c.name} ${c.autocomplete}`)) ways.push(`text input "${c.label || c.name}"`);
  }
  if (contentWords >= 60) ways.push(`${contentWords} words of content`);
  const locked = evidence.length > 0 && ways.length === 0;
  return { locked, evidence: uniq(evidence).slice(0, 6), waysIn: uniq(ways).slice(0, 6) };
}

const uniq = a => [...new Set(a)];

// Bot walls, browser checks and cookie/JS interstitials are not the project's fault: couldn't tell.
const BOT_WALL = /just a moment\.{0,3}|attention required|performing security verification|verify(?:ing)? (?:that )?you are (?:a )?human|checking (?:if the site connection is secure|your browser)|enable javascript and cookies to continue|security checkpoint|sorry, you have been blocked|ddos protection by|please complete the security check|are you a robot|press (?:&|and) hold to confirm|access denied[\s\S]{0,80}reference #/i;
// A free host waking a sleeping app shows its own page first. The app exists; the judge waits.
const ASLEEP = /service waking up|(?:app|application|service|space|server) is (?:waking|starting|spinning) up|has gone to sleep due to inactivity|this (?:app|space) is (?:sleeping|paused due to inactivity)/i;
const quoteLine = (text, m) => { const s = text.lastIndexOf('\n', m.index) + 1; const e = text.indexOf('\n', m.index); return text.slice(s, e < 0 ? undefined : e).replace(/\s+/g, ' ').trim().slice(0, 120); };

/** {title, text, words} of a first screen: the bot-wall line it shows, or null. Only short pages can be walls. */
export function findBotWall({ title = '', text = '', words = 0 } = {}) {
  if (words > 150) return null;
  const all = `${title}\n${text}`;
  const m = BOT_WALL.exec(all);
  return m ? quoteLine(all, m) : null;
}

/** {title, text, words}: the sleeping-host line it shows, or null. */
export function findAsleep({ title = '', text = '', words = 0 } = {}) {
  if (words > 80) return null;
  const all = `${title}\n${text}`;
  const m = ASLEEP.exec(all);
  return m ? quoteLine(all, m) : null;
}

// Link checks look like a browser's request, so bot managers do not send them to an error page.
const LINK_HEADERS = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', 'upgrade-insecure-requests': '1' };

/** True only if direct DNS queries say the name does not exist. A resolver failure (SERVFAIL, timeout) is not that. */
async function dnsSaysMissing(host) {
  const tries = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
  return tries.every(t => t.status === 'rejected' && /^(ENOTFOUND|ENODATA)$/.test(t.reason && t.reason.code));
}

/** Classify one link answer. dead | ok | unsure */
export function classifyLink(r) {
  if (r.status === 404 || r.status === 410) return 'dead';
  if (r.status === null && r.code === 'ENOTFOUND') return 'dead';
  if (r.status !== null && r.status < 400) return 'ok';
  return 'unsure';
}

export async function checkLinks(list, { allowLocal = false, deadline = Infinity, timeoutMs = LIMITS.linkTimeoutMs, concurrency = LIMITS.linkConcurrency, nameMissing = dnsSaysMissing } = {}) {
  const dead = [], unsure = [], ok = [];
  let i = 0;
  async function one(link) {
    const left = () => deadline - Date.now();
    if (left() < 500) return { ...link, verdict: 'unsure', why: 'out of time' };
    let r = await safeRequest(link.href, { method: 'HEAD', timeoutMs: Math.min(timeoutMs, left()), allowLocal, headers: LINK_HEADERS });
    if (!(r.status !== null && r.status < 400) && r.code !== 'ENOTFOUND' && r.code !== 'REFUSED' && left() > 500) {
      r = await safeRequest(link.href, { method: 'GET', timeoutMs: Math.min(timeoutMs, left()), allowLocal, headers: LINK_HEADERS });
    }
    let v = r.code === 'REFUSED' ? 'unsure' : classifyLink(r);
    if (v === 'dead' && r.code === 'ENOTFOUND') {
      let host = ''; try { host = new URL(link.href).hostname; } catch {}
      if (!host || !(await nameMissing(host).catch(() => false))) v = 'unsure';
    }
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

const NOT_FOUND = /\b(?:404|not found|doesn['’]t exist|does not exist|no longer (?:exists|available)|could not be found|can['’]t be found|cannot be found|no such|been removed|page you)\b/i;

/** Reserved documentation domains (example.com, .example, .test, .invalid) are placeholders: a 404 there is always dead. */
export const reservedHost = h => /(^|\.)(example\.(com|net|org)|example|test|invalid)$/i.test(String(h).replace(/:\d+$/, ''));

/**
 * Some hosts (one-page apps) answer 404 to every direct request and then draw the page in the
 * browser. For each host with 404 links (max 3), load one in a fresh context: if it draws 20+ words
 * with no "not found" (or a bot wall), that host's status codes can't tell, so its 404s are unsure.
 */
async function hostsThatDraw(browser, L, allowLocal, dead, deadline) {
  const first = new Map();
  for (const d of dead) { if (d.status !== 404) continue; try { const h = new URL(d.href).host; if (!reservedHost(h) && !first.has(h)) first.set(h, d.href); } catch {} }
  const draws = new Set();
  for (const [host, href] of [...first].slice(0, 3)) {
    if (deadline - Date.now() < 5000) break;
    const st = await openContext(browser, L, allowLocal);
    try {
      const ns = Date.now();
      const nav = await navigate(st, href, { ...L, responseMs: 5000 }, ns, Math.min(deadline - 1500, ns + 5000));
      if (nav.fail) continue;
      let text = '';
      while (Date.now() - ns < 4500 && Date.now() < deadline - 1500) {
        text = (await evalT(st.page, () => `${document.title}\n${(document.body && document.body.innerText) || ''}`, null, 1000)) || '';
        if ((text.match(/[\p{L}\p{N}]+/gu) || []).length >= 25) break;
        await sleep(200);
      }
      const words = (text.match(/[\p{L}\p{N}]+/gu) || []).length;
      if (findBotWall({ text, words }) || (words >= 20 && !NOT_FOUND.test(text))) draws.add(host);
    } finally { await st.context.close().catch(() => {}); }
  }
  return draws;
}

/** Read the first-content state; a settled small page counts from its first visible moment. */
function readPt(page, settleMs) {
  return evalT(page, settle => {
    const p = window.__pt; if (!p) return null;
    if (p.first === null && p.firstAny !== null && document.readyState === 'complete' && Date.now() - p.changed >= settle &&
        (p.nc > 0 || p.words >= 5) && !/\b(loading|please wait|one moment|just a moment)\b/i.test((document.body && document.body.innerText) || '')) {
      p.first = p.firstAny; p.firstWhat = p.words + ' words, settled below the 20-word mark';
    }
    return { first: p.first, what: p.firstWhat };
  }, settleMs, 2000);
}

/** page.evaluate with a time limit: a page that keeps its main thread busy must not stall the judge. */
function evalT(page, fn, arg, ms) {
  let t;
  return Promise.race([
    page.evaluate(fn, arg).catch(() => null),
    new Promise(r => { t = setTimeout(() => r(null), ms); }),
  ]).finally(() => clearTimeout(t));
}

/** A browser context with every request checked; redirects walked by hand. */
async function openContext(browser, L, allowLocal) {
  const context = await browser.newContext({
    viewport: VIEW, locale: 'en-US', userAgent: USER_AGENT, acceptDownloads: false,
    permissions: [], serviceWorkers: 'block', javaScriptEnabled: true,
  });
  await context.addInitScript({ content: PAGE_SCRIPT.replace('__MIN_WORDS__', L.firstContentWords).replace('__MW__', L.mediaW).replace('__MH__', L.mediaH).replace('__SETTLE__', L.settleMs) });
  const st = { context, page: null, blocked: 0, pendingRedirect: null, mainError: null };
  const hostCache = new Map();
  const hostOk = host => {
    if (!hostCache.has(host)) hostCache.set(host, checkHost(host, { allowLocal }).then(r => r.ok));
    return hostCache.get(host);
  };
  const urlOk = async u => {
    const s = checkUrlSyntax(u, { allowLocal });
    if (!s.ok || blockedHost(s.url.hostname, { allowLocal })) return false;
    return hostOk(s.url.hostname);
  };
  await context.route('**/*', async (route, request) => {
    const isMainNav = request.isNavigationRequest() && st.page && request.frame() === st.page.mainFrame();
    try {
      if (!(await urlOk(request.url()))) { st.blocked++; return route.abort('blockedbyclient'); }
      let url = request.url();
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const resp = await route.fetch({ url, maxRedirects: 0, timeout: 15000 });
        const code = resp.status();
        const loc = resp.headers()['location'];
        if (code >= 300 && code < 400 && loc) {
          const next = new URL(loc, url).href;
          if (!(await urlOk(next))) { st.blocked++; if (isMainNav) st.pendingRedirect = { refused: next }; return route.abort('blockedbyclient'); }
          if (isMainNav) { st.pendingRedirect = { next, status: code }; return route.abort('aborted'); }
          url = next; continue;
        }
        return route.fulfill({ response: resp });
      }
      return route.abort('failed');
    } catch (e) {
      if (isMainNav) st.mainError = String(e.message || e).split('\n')[0].slice(0, 160);
      try { await route.abort('failed'); } catch {}
    }
  });
  await context.routeWebSocket(/.*/, async ws => {
    if (await urlOk(ws.url().replace(/^ws/, 'http'))) ws.connectToServer(); else ws.close();
  });
  const page = await context.newPage();
  st.page = page;
  context.on('page', p => { if (p !== page) p.close().catch(() => {}); });
  page.on('dialog', d => d.dismiss().catch(() => {}));
  page.on('download', d => d.cancel().catch(() => {}));
  page.on('pageerror', () => {});
  return st;
}

/** Navigate, following redirects one checked hop at a time. Returns {resp, hops} or {fail}. */
async function navigate(st, target, L, navStart, deadline) {
  let hops = 0;
  for (;;) {
    st.pendingRedirect = null; st.mainError = null;
    try {
      const resp = await st.page.goto(target, { waitUntil: 'commit', timeout: Math.max(1000, Math.min(L.responseMs - (Date.now() - navStart), deadline - Date.now())) });
      return { resp, hops };
    } catch (e) {
      const pr = st.pendingRedirect;
      if (pr && pr.next) {
        if (++hops > MAX_REDIRECTS) return { fail: { error: 'more than 5 redirects', why: 'too many redirects' } };
        target = pr.next; continue;
      }
      if (pr && pr.refused) return { fail: { refused: pr.refused } };
      return { fail: { message: String(e.message || e).split('\n')[0], inner: st.mainError } };
    }
  }
}

/** Poll until first useful content (and optionally shoot). Returns first-content epoch ms or null. */
async function waitFirst(page, L, navStart, deadline, onTick) {
  let first = null, what = null;
  while (Date.now() - navStart < L.emptyMs && Date.now() < deadline) {
    const pt = await readPt(page, L.settleMs);
    if (pt && pt.first !== null && first === null) { first = pt.first; what = pt.what; if (onTick) await onTick('first', first, what); }
    if (onTick && (await onTick('tick', first)) === 'stop') break;
    if (!onTick && first !== null) break;
    await sleep(L.pollMs);
  }
  if (first === null) {
    const pt = await readPt(page, L.settleMs);
    if (pt && pt.first !== null) { first = pt.first; what = pt.what; }
  }
  if (first !== null && first - navStart > L.emptyMs) first = null;
  return { first, what };
}

/**
 * Visit one URL. opts: {out, allowLocal, onStep, limits}
 * Test-only opts: {trust: options for prepareTrust}. Not reachable from the CLI.
 * Always resolves with a result object, never rejects.
 */
export async function visit(input, opts = {}) {
  const L = { ...LIMITS, ...(opts.limits || {}) };
  const allowLocal = opts.allowLocal === true;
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
    firstContentMs: null, firstContentRuns: [], firstContent: null, wordsFirstScreen: null, emptyAt10s: null,
    door: { locked: false, evidence: [], waysIn: [] },
    links: { checked: 0, dead: [], unsure: 0 },
    madeUp: null, phone: null, meta: null, text: '', shots: [], timings: {}, errors: [], couldNotTell: [], refused: null, notJudged: null, asleep: null,
  };
  const notJudged = why => { result.notJudged = why; result.couldNotTell.push(`not judged: ${why}`); };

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

    // 2. Inside a Sprite, trust its egress CA (skipped on the Mac).
    const trust = prepareTrust(opts.trust || {});
    if (trust.active) step('trust', !trust.error, trust.error ? { why: trust.error } : {});
    if (trust.error) { notJudged(trust.error); return; }
    if (out) await fs.mkdir(out, { recursive: true });

    browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
    const st = await openContext(browser, L, allowLocal);
    const page = st.page;
    step('launch', true);

    // 3. Navigate.
    const navStart = Date.now();
    const nav = await navigate(st, c.url.href, L, navStart, deadline);
    if (nav.fail) {
      const f = nav.fail;
      if (f.refused) {
        result.refused = 'redirect to a refused address';
        result.couldNotTell.push(`not visited: redirected to ${short(f.refused)}, which the URL rules refuse`);
        step('navigate', false, { why: 'redirect refused' }); return;
      }
      if (f.error) { result.errors.push(f.error); step('navigate', false, { why: f.why }); return; }
      const ours = ourSideFailure(`${f.inner || ''} ${f.message}`, { egress: trust.active });
      if (ours) { notJudged(ours); step('navigate', false, { why: ours }); return; }
      const msg = f.message;
      if (/Timeout/i.test(msg)) result.errors.push(`no response in ${Math.round(L.responseMs / 1000)} s`);
      else if (/ERR_NAME_NOT_RESOLVED/.test(msg)) result.errors.push('the address does not resolve');
      else result.errors.push(`could not load: ${(f.inner || msg).slice(0, 120)}`);
      step('navigate', false, { why: result.errors.at(-1) });
      return;
    }
    const resp = nav.resp;
    result.status = resp ? resp.status() : null;
    result.finalUrl = page.url();
    result.timings.responseMs = Date.now() - navStart;
    step('navigate', true, { status: result.status, redirects: nav.hops });
    const egressErr = resp && resp.headers()['x-sprite-egress-error'];
    if (egressErr) { result.status = null; notJudged(`the Sprite egress proxy refused the request (${String(egressErr).slice(0, 40)})`); return; }

    // 4. First useful content; desktop shot at first content + 500 ms or at 3 s.
    let shot1 = false;
    const shoot = async (name, ok) => {
      if (!out) return;
      const file = path.join(out, name);
      try { await page.screenshot({ path: file, type: 'jpeg', quality: 70, timeout: 5000 }); result.shots.push(file); step(`shot_${name.replace('.jpg', '')}`, ok); }
      catch (e) { result.errors.push(`screenshot ${name}: ${String(e.message).split('\n')[0].slice(0, 80)}`); }
    };
    let firstSeen = null;
    const w1 = await waitFirst(page, L, navStart, deadline, async (kind, first) => {
      if (kind === 'first') { firstSeen = first; step('first_content', true, { ms: Math.max(0, first - navStart) }); return; }
      const since = Date.now() - navStart;
      if (!shot1 && ((first !== null && Date.now() >= first + 500) || since >= L.shotFallbackMs)) { shot1 = true; await shoot('desktop.jpg', true); }
      if (first !== null && shot1 && Date.now() >= first + 500) return 'stop';
    });
    const firstMs = w1.first === null ? null : Math.max(0, w1.first - navStart);
    result.emptyAt10s = firstMs === null;
    if (result.emptyAt10s) step('first_content', false, { why: `nothing useful by ${L.emptyMs / 1000} s` });
    if (!shot1) await shoot('desktop.jpg', !result.emptyAt10s);
    result.firstContentMs = firstMs;
    result.firstContent = w1.what;
    result.firstContentRuns = [firstMs];

    // 5. Read the first screen as it is now.
    let snap = null;
    snap = await evalT(page, max => {
      const pt = window.__pt; if (!pt) return null;
      const m = pt.measure();
      return { m, controls: pt.controls(), links: pt.links(max), title: document.title, head: pt.head(), text: (document.body && document.body.innerText) || '' };
    }, L.maxLinks, 5000);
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
    if (snap) {
      const seen = { title: snap.title || '', text: snap.text || '', words: snap.m.words };
      const wall = findBotWall(seen);
      if (wall) { result.ok = false; notJudged(`bot wall: "${wall}"`); step('bot_wall', false, { why: wall }); return; }
      const asleep = findAsleep(seen);
      if (asleep) { result.ok = false; result.asleep = asleep; result.couldNotTell.push(`the host was waking a sleeping app: "${asleep}"`); step('asleep', false, { why: asleep }); return; }
    }

    // 6. Slow on the first load? Load once more in a fresh context in the same warm browser.
    //    The faster of the two counts, so a cold start alone is not a finding.
    if (result.ok && firstMs !== null && firstMs > L.slowMs) {
      if (deadline - Date.now() < L.slowMs + 2000) result.couldNotTell.push('no second load for slow: out of time');
      else {
        const st2 = await openContext(browser, L, allowLocal);
        const ns2 = Date.now();
        const L2 = { ...L, emptyMs: Math.min(L.emptyMs, deadline - ns2 - 1500) };
        const nav2 = await navigate(st2, result.finalUrl || c.url.href, L2, ns2, deadline);
        let ms2 = null;
        if (!nav2.fail) { const w2 = await waitFirst(st2.page, L2, ns2, deadline); ms2 = w2.first === null ? null : Math.max(0, w2.first - ns2); }
        await st2.context.close().catch(() => {});
        result.firstContentRuns = [firstMs, ms2];
        if (ms2 !== null && ms2 < firstMs) result.firstContentMs = ms2;
        step('second_load', ms2 !== null, { ms: ms2 });
      }
    }
    result.timings.firstContentMs = result.firstContentMs;

    // 7. Links (node side, pinned DNS) in parallel with the phone shot.
    const linkList = snap ? snap.links : [];
    const linksP = checkLinks(linkList, { allowLocal, deadline, timeoutMs: L.linkTimeoutMs, concurrency: L.linkConcurrency })
      .then(async r => {
        if (r.dead.some(d => d.status === 404)) {
          const draws = await hostsThatDraw(browser, L, allowLocal, r.dead, deadline);
          const moved = r.dead.filter(d => d.status === 404 && draws.has(new URL(d.href).host));
          if (moved.length) {
            r.dead = r.dead.filter(d => !moved.includes(d));
            r.unsureList.push(...moved.map(d => ({ ...d, status: '404, but the page draws in a browser' })));
            r.unsure = r.unsureList.length;
          }
        }
        return r;
      })
      .then(r => { result.links = { checked: r.checked, dead: r.dead, unsure: r.unsure }; result.linksUnsure = r.unsureList; step('links', true, { checked: r.checked, dead: r.dead.length, unsure: r.unsure }); });
    let phoneHead = null;
    const phoneP = (async () => {
      if (Date.now() > deadline - 3000) { result.couldNotTell.push('no phone screenshot: out of time'); return; }
      const ps = Date.now();
      try {
        await page.setViewportSize(PHONE);
        await page.reload({ waitUntil: 'load', timeout: Math.max(1000, Math.min(8000, deadline - Date.now() - 2000)) }).catch(() => {});
        while (Date.now() - ps < 6000 && Date.now() < deadline - 1500) {
          const pt = await readPt(page, L.settleMs);
          if (pt && pt.first !== null && Date.now() >= pt.first + 500) break;
          await sleep(L.pollMs);
        }
        // Let it settle (loaded + quiet), then read sideways scroll and the head from this same load.
        while (Date.now() < deadline - 2500 && Date.now() - ps < 9000) {
          const ok = await evalT(page, () => !!(window.__pt && window.__pt.head().settled), null, 1000);
          if (ok) break;
          await sleep(L.pollMs);
        }
        const ph = await evalT(page, () => window.__pt ? { side: window.__pt.sideways(), head: window.__pt.head() } : null, null, 2000);
        if (ph && ph.head.settled) { result.phone = ph.side; phoneHead = ph.head; }
        await shoot('phone.jpg', true);
      } catch (e) { result.errors.push(`phone shot: ${String(e.message).split('\n')[0].slice(0, 80)}`); }
      if (out && !result.shots.some(f => f.endsWith('phone.jpg'))) result.couldNotTell.push('no phone screenshot: the page did not respond after the reload');
    })();
    await Promise.all([linksP, phoneP]);
    if (snap && !result.phone) result.couldNotTell.push('phone view: could not tell whether it scrolls sideways');
    // Title and preview tags: the latest read taken after the page settled; none settled = couldn't tell.
    const h = [phoneHead, snap && snap.head].find(x => x && x.settled) || null;
    const any = h || (snap && snap.head) || null;
    if (any) {
      if (h) result.title = (h.title || '').trim().slice(0, 200) || null;
      result.meta = { ogImage: any.ogImage, twitterImage: any.twitterImage, ogTitle: any.ogTitle, settled: !!h };
      if (!h) result.couldNotTell.push('title and preview tags: the page never settled');
    }
    if (result.links.unsure) result.couldNotTell.push(`${result.links.unsure} of ${result.links.checked} links: couldn't tell`);
    if (st.blocked) result.blockedRequests = st.blocked;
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
  const r = await visit(url, { out, onStep: s => process.stderr.write(JSON.stringify({ t: s.t, step: s.step, ok: s.ok }) + '\n') });
  if (!printed) { printed = true; clearTimeout(hard); emit(r); }
  const failed = r.errors.some(e => /^(judge error|hard limit)/.test(e));
  process.exit(failed ? 1 : 0);
}
