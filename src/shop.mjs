// The shop: takes a link, hires a judge, writes the slip, decides the trophy, keeps the books.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkUrl, safeRequest } from '../judge/urlcheck.mjs';
import { checkRepo, parseRepoUrl } from './repo.mjs';
import { verdict, evaluate, FLOP_POOL } from './verdict.mjs';
import { publicGitHub } from './connectors.mjs';

export const LIMITS = { perHour: 6, perDay: 250, atOnce: 2, waiting: 6, keepMs: 24 * 36e5, spendUsd: 3, modelOffMs: 30 * 60000, modelSlowMs: 10 * 60000 };

export const FIX = {
  broken_page: 'Open the live link yourself after every deploy.',
  locked_door: 'Put a working demo outside the door. No sign-in.',
  slow: 'Show something useful first and load the rest after.',
  too_much_to_read: 'Cut the first screen to one sentence and one button.',
  missing_piece: 'Fix or remove the dead links before a judge clicks one.',
  no_live_page: 'Put a link people can open at the top of the README.',
  one_day_build: 'Send a working version early, then keep improving it.',
  made_up_user: 'Show one real person using it.',
  unproven_claim: 'Put the test or the data right under the claim.',
  sideways_scroll: 'Open it on a phone and stop it sliding sideways.',
  default_title: 'Give the browser tab a real name.',
  no_preview: 'Add a preview image so the link shows something when shared.',
};

/** The visitor's address. Only `trusted` (one header name, set by whoever runs the proxy) is
 *  believed, and only its last entry, which the proxy itself wrote. Anything else a visitor can
 *  type, so without a trusted header the socket's address is used. */
// A host that sleeps is a different fix from a page that is heavy: the evidence tells them apart.
export const FIX_ASLEEP = 'Wake it before judging, or pay for a host that stays up.';
export const fixFor = t => !t ? null : t.reason === 'slow' && t.evidence?.asleep ? FIX_ASLEEP : FIX[t.reason];

export function visitorAddress(headers, socketAddress, trusted) {
  const name = String(trusted || '').trim().toLowerCase();
  const v = name ? headers[name] : undefined;
  if (typeof v !== 'string') return socketAddress;
  const last = v.split(',').map(s => s.trim()).filter(Boolean).at(-1);
  return last || socketAddress;
}

/** For finding out which header the proxy sets: header NAMES, and for address-like names only
 *  whether there are one or several entries and whether any equals the socket address. No values. */
export function describeHeaders(headers, socketAddress) {
  const names = Object.keys(headers).map(n => n.toLowerCase()).sort();
  const sock = String(socketAddress || '').replace(/^::ffff:/, '');
  const address = {};
  for (const n of names.filter(n => /ip|forwarded|client/i.test(n))) {
    const entries = String(headers[n] ?? '').split(',').map(s => s.trim()).filter(Boolean);
    address[n] = { entries: entries.length > 1 ? 'several' : entries.length ? 'one' : 'none', anyEqualsSocket: entries.some(e => e.replace(/^\[|\]$/g, '').replace(/^::ffff:/, '') === sock) };
  }
  return { names, address };
}

export function createShop({ driver, github, ask = null, engrave = 'both', scorer, scorerName = 'word overlap', matcher = null, dataDir, flops, limits = {}, now = Date.now, check = checkUrl }) {
  const L = { ...LIMITS, ...limits };
  const shots = path.join(dataDir, 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'shop.db'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, at INTEGER, kind TEXT, state TEXT, body TEXT);
    CREATE TABLE IF NOT EXISTS judges(name TEXT PRIMARY KEY, at INTEGER, hired INTEGER, fired INTEGER, total_ms INTEGER);
    CREATE TABLE IF NOT EXISTS hits(who TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS spend(at INTEGER, usd REAL);
    CREATE TABLE IF NOT EXISTS nights(at INTEGER PRIMARY KEY, body TEXT);
    CREATE TABLE IF NOT EXISTS picks(at INTEGER, by TEXT);`);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const salt = randomBytes(32); // forgotten on restart, so stored hashes can't be turned back into addresses
  const queue = []; let busy = 0;
  let modelOffUntil = 0; // set when the model has no credit (402/403, 30 min) or timed out (10 min)

  const save = j => run('INSERT INTO jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, body=excluded.body', j.id, j.at, j.kind, j.state, JSON.stringify(j));
  const load = id => { const r = one('SELECT body FROM jobs WHERE id=?', id); return r ? JSON.parse(r.body) : null; };
  const spent = () => one('SELECT COALESCE(SUM(usd),0) s FROM spend').s;

  function step(j, label) {
    const s = { label, ms: null }; const t = now();
    j.steps.push(s); save(j);
    return (text) => { s.ms = now() - t; if (text) s.label = text; save(j); };
  }

  async function visitWithJudge(j, url) {
    const name = `visit-${randomBytes(5).toString('hex')}`;
    const t0 = now();
    run('INSERT INTO judges VALUES(?,?,?,?,?)', name, t0, 0, 0, null);
    let page;
    try {
      let done = step(j, 'Starting a fresh judge Sprite');
      await driver.hire(name);
      run('UPDATE judges SET hired=1 WHERE name=?', name);
      done('Started a fresh judge Sprite');
      done = step(j, 'Judge is looking at the page');
      page = await driver.visit(name, url);
      done('Judge looked at the page');
      if (page.shots?.length) {
        done = step(j, 'Developing the photos');
        const dir = path.join(shots, j.id); fs.mkdirSync(dir, { recursive: true });
        const got = [];
        for (const w of ['desktop', 'phone']) {
          try { const b = await driver.photo(name, w); if (b[0] === 0xff && b[1] === 0xd8 && b.length < 4e6) { fs.writeFileSync(path.join(dir, `${w}.jpg`), b); got.push(w); } } catch { /* a missing photo is not a failed visit */ }
        }
        j.photos = got;
        done('Developed the photos');
      }
    } finally {
      const done = step(j, 'Letting the judge go');
      let gone = false;
      for (let i = 0; i < 3 && !gone; i++) { try { await driver.fire(name); gone = true; } catch { await new Promise(r => setTimeout(r, 400 * (i + 1))); } }
      if (gone) run('UPDATE judges SET fired=1,total_ms=? WHERE name=?', now() - t0, name);
      done(gone ? 'Destroyed the judge Sprite' : 'The judge Sprite is still there (retrying later)');
    }
    return page;
  }

  async function work(j) {
    j.state = 'judging'; save(j);
    try {
      let repo = null, page = null, target = j.url;
      if (parseRepoUrl(j.url)) {
        const done = step(j, 'Reading the repo');
        repo = await checkRepo(j.url, { ghFetch: publicGitHub(github), checkLink: href => safeRequest(href, { timeoutMs: 6000 }) });
        done(repo.ok ? `Read the repo: ${repo.commits.count}${repo.commits.capped ? '+' : ''} commits` : 'Could not read the repo');
        if (!repo.ok) { j.state = 'failed'; j.message = 'That repo is private, missing or not answering. Try the live page instead.'; return save(j); }
        target = repo.liveLink && !repo.liveLink.unsure ? repo.liveLink.href : null;
        j.title = repo.repo;
      }
      if (target) page = await visitWithJudge(j, target);
      if (page?.refused) { j.state = 'failed'; j.message = 'The judge only visits public web pages, and that link leads somewhere else.'; return save(j); }
      if (page && page.errors?.some(e => /^judge error|^hard limit/.test(e)) && page.status === null) { j.state = 'failed'; j.message = "The judge couldn't get a clear look. Try again in a minute."; return save(j); }

      const title = (j.title || page?.title || new URL(j.url).hostname).slice(0, 60);
      const opts = { flops, scorer, title, engrave };
      // Pinecone picks among the losses with this reason; when it has no answer, word overlap does.
      const top = matcher ? evaluate(page, repo).findings[0] : null;
      if (top) {
        let hit = null;
        try { hit = await matcher.closest({ title, text: page?.text || '', finding: top.say }, { reasons: [FLOP_POOL[top.reason] || top.reason] }); } catch { hit = null; }
        if (hit) opts.scorer = (_, f) => (f.id === hit.id ? 1 : 0);
        run('INSERT INTO picks VALUES(?,?)', now(), hit ? 'pinecone' : 'words');
      }
      let v = await verdict(page, repo, opts);
      if (v.trophy && ask && spent() < L.spendUsd && now() >= modelOffUntil) {
        const done = step(j, 'Engraving');
        try {
          const lines = await ask({ reason: v.trophy.reason, say: v.trophy.say, evidence: v.trophy.evidence, title });
          if (lines) { run('INSERT INTO spend VALUES(?,?)', now(), lines.usd); v = await verdict(page, repo, { ...opts, lines }); }
        } catch (e) { // the written lines are good enough; a model with no credit is left alone for a while
          if (e?.status === 401 || e?.status === 402 || e?.status === 403) modelOffUntil = now() + L.modelOffMs;
          else if (e?.name === 'TimeoutError') modelOffUntil = now() + L.modelSlowMs;
        }
        done('Engraved the plate');
      }
      Object.assign(j, { state: 'done', title, trophy: v.trophy, clerk: v.clerk, fix: fixFor(v.trophy),
        also: v.findings.slice(1).map(f => f.say), couldNotTell: v.couldNotTell, checked: v.checked,
        shots: (j.photos || []).map(w => ({ src: `/api/inspect/${j.id}/shot/${w}`, alt: `The project on a ${w === 'phone' ? 'phone' : 'laptop'}, as the judge saw it`, caption: w === 'phone' ? 'Phone' : v.trophy ? null : 'What the judge saw' })) });
      save(j);
    } catch (e) {
      console.error('inspection failed', j.id, String(e.message || e).slice(0, 200));
      j.state = 'failed'; j.message = "The judge didn't turn up. Try again in a minute."; save(j);
    }
  }

  function pump() {
    while (busy < L.atOnce && queue.length) {
      const { j, end } = queue.shift(); busy++;
      work(j).finally(() => { busy--; end(j); pump(); });
    }
  }
  function enqueue(url, kind) {
    const j = { id: randomBytes(16).toString('hex'), at: now(), kind, state: 'waiting', url, steps: [] };
    save(j);
    const finished = new Promise(end => queue.push({ j, end })); pump();
    return { j, finished };
  }

  /** A visitor's request. Returns {status, body}. */
  async function inspect(raw, address) {
    if (typeof raw !== 'string' || raw.length > 500) return { status: 400, body: { message: 'Paste one link, starting with https://' } };
    const who = createHmac('sha256', salt).update(String(address || 'unknown')).digest('hex').slice(0, 24);
    const t = now();
    if (one('SELECT COUNT(*) n FROM hits WHERE who=? AND at>?', who, t - 36e5).n >= L.perHour) return { status: 429, body: { message: `That's ${L.perHour} trophies in an hour. Come back in a bit.` } };
    if (one("SELECT COUNT(*) n FROM jobs WHERE kind='visitor' AND at>?", t - 864e5).n >= L.perDay) return { status: 429, body: { message: 'The shop has handed out every trophy it had today. The sample still works.' } };
    if (queue.length >= L.waiting) return { status: 503, body: { message: 'Every judge is out on a visit. Try again in a minute.' } };
    run('INSERT INTO hits VALUES(?,?)', who, t);
    const c = await check(raw);
    if (!c.ok) return { status: 400, body: { message: c.code === 'ENOTFOUND' ? "That address doesn't exist. Check the spelling." : 'The judge only visits public web pages. Paste a normal https:// link.' } };
    const { j } = enqueue(c.url.href, 'visitor');
    return { status: 202, body: { id: j.id } };
  }

  /** The night run and the sample use the same path as visitors. */
  const inspectOwn = (url, kind = 'own') => enqueue(url, kind).finished;

  async function sweep() {
    const old = now() - L.keepMs;
    for (const r of db.prepare("SELECT id FROM jobs WHERE at<? AND kind='visitor'").all(old)) { fs.rmSync(path.join(shots, r.id), { recursive: true, force: true }); run('DELETE FROM jobs WHERE id=?', r.id); }
    run('DELETE FROM hits WHERE at<?', old);
    // a judge left over from a crash is let go now
    for (const r of db.prepare('SELECT name FROM judges WHERE fired=0 AND at<?').all(now() - 180000)) { try { await driver.fire(r.name); run('UPDATE judges SET fired=1 WHERE name=?', r.name); } catch { /* next sweep */ } }
  }

  const lastPick = () => one('SELECT by FROM picks ORDER BY rowid DESC LIMIT 1')?.by || null;
  const countPicks = by => one('SELECT COUNT(*) n FROM picks WHERE by=?', by).n;
  function proof() {
    const g = one('SELECT SUM(hired) hired, SUM(hired AND fired) fired FROM judges');
    const ms = db.prepare('SELECT total_ms t FROM judges WHERE total_ms IS NOT NULL AND hired=1 ORDER BY total_ms').all().map(r => r.t);
    return { judgesHired: g.hired || 0, judgesLetGo: g.fired || 0, medianVisitMs: ms.length ? ms[Math.floor(ms.length / 2)] : null, visitsTimed: ms.length,
      modelSpendUsd: Math.round(spent() * 1e4) / 1e4, modelCapUsd: L.spendUsd, closestLossBy: lastPick() === 'pinecone' ? 'Pinecone' : scorerName,
      closestLossCounts: matcher ? { pineconeAnswered: countPicks('pinecone'), fellBackToWordOverlap: countPicks('words') } : null,
      engravingBy: ask && spent() < L.spendUsd && now() >= modelOffUntil ? (engrave === 'clerk' ? "a language model, clerk's line only" : 'a language model') : 'written lines', judgeRunsIn: driver.kind };
  }

  for (const r of db.prepare("SELECT body FROM jobs WHERE state IN ('waiting','judging')").all()) { const j = JSON.parse(r.body); j.state = 'failed'; j.message = 'The shop restarted mid-visit. Try again.'; save(j); }

  return { inspect, inspectOwn, sweep, proof, load, shotPath: (id, w) => path.join(shots, id, `${w}.jpg`),
    addNight: body => run('INSERT INTO nights VALUES(?,?)', now(), JSON.stringify(body)),
    lastNight: () => { const r = one('SELECT at,body FROM nights ORDER BY at DESC LIMIT 1'); return r ? { at: r.at, ...JSON.parse(r.body) } : null; }, close: () => db.close() };
}
