// Shared URL rules for the cold judge and the shop.
// A URL is allowed only if it is http(s), on a default or listed port, names a real
// public host (never an IP literal), and every address that host resolves to is public.
import net from 'node:net';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';

export const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);
export const MAX_REDIRECTS = 5;

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet', '.corp', '.private'];

// Everything that is not ordinary public unicast.
// Two lists: one BlockList matches IPv4 addresses against IPv6 rules via the mapped form.
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked4.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  // only 2000::/3 is global unicast; block the rest of the space
  ['::', 3], ['4000::', 2], ['8000::', 1],
  // inside 2000::/3: special-purpose, documentation, 6to4, Teredo/ORCHID, new doc range
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) blocked6.addSubnet(a, p, 'ipv6');
// ::ffff:0:0/96 (IPv4-mapped), ::/128, ::1, 64:ff9b::/96 and fc00::/7, fe80::/10, ff00::/8
// all fall inside the ranges above.

export function isPublicAddress(ip) {
  const fam = net.isIP(ip);
  if (fam === 0) return false;
  return fam === 4 ? !blocked4.check(ip, 'ipv4') : !blocked6.check(ip, 'ipv6');
}

const LOOPBACK_V4 = '127.0.0.1';

/**
 * Syntax-only check. Returns {ok:true, url:URL} or {ok:false, reason}.
 * opts.allowLocal lets exactly the host 127.0.0.1 (any port) through, for tests.
 */
export function checkUrlSyntax(input, opts = {}) {
  let u;
  try { u = input instanceof URL ? new URL(input.href) : new URL(String(input).trim()); }
  catch { return { ok: false, reason: 'not a valid URL' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: `scheme ${u.protocol} not allowed` };
  if (u.username || u.password) return { ok: false, reason: 'credentials in URL not allowed' };
  // WHATWG parsing already turns decimal, hex and octal IPv4 forms into dotted quads.
  let host = u.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (opts.allowLocal && bare === LOOPBACK_V4) return { ok: true, url: u, local: true };
  if (!ALLOWED_PORTS.has(u.port)) return { ok: false, reason: `port ${u.port} not allowed` };
  if (net.isIP(bare)) return { ok: false, reason: 'IP address instead of a host name' };
  if (!host) return { ok: false, reason: 'no host' };
  if (host === 'localhost' || BLOCKED_SUFFIXES.some(s => host.endsWith(s))) return { ok: false, reason: `host ${host} is internal` };
  if (!host.includes('.')) return { ok: false, reason: 'single-label host' };
  const labels = host.split('.');
  if (/^\d+$/.test(labels[labels.length - 1]) || /^0x[0-9a-f]+$/i.test(labels[labels.length - 1])) return { ok: false, reason: 'numeric top-level label' };
  return { ok: true, url: u };
}

/** Resolve and require every address to be public. Returns {ok, addresses} or {ok:false, reason, code}. */
export async function checkHost(hostname, opts = {}) {
  let host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) host = host.slice(1, -1);
  if (opts.allowLocal && host === LOOPBACK_V4) return { ok: true, addresses: [{ address: LOOPBACK_V4, family: 4 }] };
  if (net.isIP(host)) return { ok: false, reason: 'IP address instead of a host name' };
  let addrs;
  try { addrs = await (opts.lookup || dns.promises.lookup)(host, { all: true, verbatim: true }); }
  catch (e) { return { ok: false, reason: `DNS: ${e.code || e.message}`, code: e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? 'ENOTFOUND' : (e.code || 'DNS') }; }
  if (!addrs.length) return { ok: false, reason: 'DNS: no addresses', code: 'ENOTFOUND' };
  const bad = addrs.find(a => !isPublicAddress(a.address));
  if (bad) return { ok: false, reason: `resolves to a non-public address`, code: 'REFUSED' };
  return { ok: true, addresses: addrs };
}

/** Full check: syntax then DNS. */
export async function checkUrl(input, opts = {}) {
  const s = checkUrlSyntax(input, opts);
  if (!s.ok) return { ...s, code: 'REFUSED' };
  const h = await checkHost(s.url.hostname, opts);
  if (!h.ok) return { ok: false, reason: h.reason, code: h.code, url: s.url };
  return { ok: true, url: s.url, addresses: h.addresses };
}

/**
 * HTTP request from node with the host pinned to the addresses we checked, so a DNS
 * answer cannot change between the check and the connect. Follows up to MAX_REDIRECTS,
 * checking each hop. Never sends a body. Resolves {status, finalUrl, redirects} or
 * {status:null, error, code}.
 */
export async function safeRequest(input, { method = 'GET', timeoutMs = 5000, allowLocal = false, headers = {}, signal } = {}) {
  let current = String(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const c = await checkUrl(current, { allowLocal });
    if (!c.ok) return { status: null, error: c.reason, code: c.code, finalUrl: current, redirects: hop };
    const res = await oneRequest(c.url, c.addresses, method, timeoutMs, headers, signal);
    if (res.error) return { ...res, finalUrl: current, redirects: hop };
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hop === MAX_REDIRECTS) return { status: null, error: 'too many redirects', code: 'REDIRECTS', finalUrl: current, redirects: hop };
      current = new URL(res.location, c.url).href;
      continue;
    }
    return { status: res.status, finalUrl: current, redirects: hop };
  }
}

function oneRequest(url, addresses, method, timeoutMs, headers, signal) {
  return new Promise(resolve => {
    const mod = url.protocol === 'https:' ? https : http;
    let done = false;
    const finish = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    const pinned = (hostname, options, cb) => {
      const list = addresses.map(a => ({ address: a.address, family: a.family }));
      if (options && options.all) cb(null, list); else cb(null, list[0].address, list[0].family);
    };
    const req = mod.request(url, {
      method, lookup: pinned, signal,
      headers: { 'user-agent': USER_AGENT, accept: '*/*', ...headers },
    }, res => {
      finish({ status: res.statusCode, location: res.headers.location });
      res.destroy();
    });
    const t = setTimeout(() => { finish({ status: null, error: 'timeout', code: 'TIMEOUT' }); req.destroy(); }, timeoutMs);
    req.on('error', e => finish({ status: null, error: e.code || e.message, code: e.code || 'ERROR' }));
    req.end();
  });
}

export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 ParticipationTrophyJudge/1.0';
