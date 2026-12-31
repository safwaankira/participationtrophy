// Repo checks from recorded GitHub answers (test/fixtures/repos/*.json, made by record.mjs).
// No network: ghFetch reads the recording and checkLink is a stub.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRepo, parseRepoUrl, demoLinks, findClaims, isClaimLine, commitStats } from '../src/repo.mjs';
import { evaluate } from '../src/verdict.mjs';
import { findMadeUp } from '../judge/textcheck.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'repos');
const load = name => JSON.parse(fs.readFileSync(path.join(DIR, name + '.json'), 'utf8'));
const MB = 'swarmdeepsea__morning-box', TS = 'safwaankira__trash2stock';
const urlOf = name => 'https://github.com/' + name.replace('__', '/');
const fetcher = rec => async p => {
  if (!(p in rec)) throw new Error(`not recorded: ${p}`);
  return structuredClone(rec[p]);
};
const ok200 = async () => ({ status: 200 });
const b64 = s => Buffer.from(s, 'utf8').toString('base64');

/** A copy of a recording with some answers changed. */
function variant(name, { readme, dates, meta, tree } = {}) {
  const rec = structuredClone(load(name));
  const base = '/repos/' + name.replace('__', '/');
  if (readme !== undefined) rec[base + '/readme'] = readme === null ? { status: 404, body: null } : { status: 200, body: { content: b64(readme), encoding: 'base64' } };
  if (meta) rec[base].body = { ...rec[base].body, ...meta };
  if (tree) for (const k of Object.keys(rec)) if (k.includes('/git/trees/')) rec[k] = { status: 200, body: { tree: tree.map(p => ({ path: p })) } };
  if (dates) {
    for (const k of Object.keys(rec)) if (k.includes('/commits?')) delete rec[k];
    rec[base + '/commits?per_page=100&page=1'] = { status: 200, body: dates.map(d => ({ commit: { author: { date: d }, committer: { date: '2027-01-01T00:00:00Z' } } })) };
  }
  return rec;
}

describe('recorded real repos', () => {
  test('morning-box: long history, homepage is the demo, nothing flagged', async () => {
    const rec = load(MB);
    const r = await checkRepo(urlOf(MB), { ghFetch: fetcher(rec), checkLink: ok200 });
    assert.equal(r.ok, true);
    assert.equal(r.commits.count, 70);
    assert.ok(r.commits.days >= 5);
    assert.equal(r.oneDayBuild, false);
    assert.equal(r.homepage, 'https://swarmdeepsea.github.io/morning-box/');
    assert.equal(r.liveLink.href, r.homepage, 'homepage is tried first');
    assert.deepEqual(r.claims, []);
    assert.equal(r.madeUp, null);
    assert.deepEqual(evaluate(null, r).findings, []);
  });

  test('trash2stock: no homepage field, live link found in the README', async () => {
    const r = await checkRepo(urlOf(TS), { ghFetch: fetcher(load(TS)), checkLink: ok200 });
    assert.equal(r.homepage, null);
    assert.equal(r.demoLinks[0].href, 'https://trash2stock.fly.dev');
    assert.equal(r.liveLink.href, 'https://trash2stock.fly.dev');
    assert.equal(r.commits.count, 5);
    assert.deepEqual(evaluate(null, r).findings, []);
  });
});

describe('variants of the recordings', () => {
  test('all commits within 24 hours is one_day_build (author dates, not committer dates)', async () => {
    const rec = variant(TS, { dates: ['2026-12-20T10:00:00Z', '2026-12-20T14:00:00Z', '2026-12-21T07:30:00Z'] });
    const r = await checkRepo(urlOf(TS), { ghFetch: fetcher(rec), checkLink: ok200 });
    assert.equal(r.oneDayBuild, true);
    assert.equal(r.commits.hours, 21.5);
    const f = evaluate(null, r).findings;
    assert.deepEqual(f.map(x => x.reason), ['one_day_build']);
    assert.match(f[0].say, /All 3 commits landed within 21\.5 hours/);
  });

  test('a single commit is one_day_build; 25 hours is not; a fork is not', async () => {
    let r = await checkRepo(urlOf(TS), { ghFetch: fetcher(variant(TS, { dates: ['2026-12-20T10:00:00Z'] })), checkLink: ok200 });
    assert.equal(r.oneDayBuild, true);
    assert.match(evaluate(null, r).findings[0].say, /single commit/);
    r = await checkRepo(urlOf(TS), { ghFetch: fetcher(variant(TS, { dates: ['2026-12-20T10:00:00Z', '2026-12-21T11:00:00Z'] })), checkLink: ok200 });
    assert.equal(r.oneDayBuild, false);
    r = await checkRepo(urlOf(TS), { ghFetch: fetcher(variant(TS, { dates: ['2026-12-20T10:00:00Z'], meta: { fork: true } })), checkLink: ok200 });
    assert.equal(r.oneDayBuild, false);
  });

  test('private or missing repo: couldn\'t tell, no findings', async () => {
    const r = await checkRepo('https://github.com/someone/gone', { ghFetch: async () => ({ status: 404, body: null }) });
    assert.equal(r.ok, false);
    assert.equal(r.private, true);
    assert.match(r.couldNotTell.join(' '), /private or missing/);
    const e = evaluate(null, r);
    assert.deepEqual(e.findings, []);
    assert.ok(e.checked.filter(c => c.check !== 'made_up_user').every(c => c.result === "couldn't tell"));
  });

  test('GitHub down for commits is couldn\'t tell, never one_day_build', async () => {
    const rec = variant(TS, {});
    for (const k of Object.keys(rec)) if (k.includes('/commits?')) rec[k] = { status: 502, body: null };
    const r = await checkRepo(urlOf(TS), { ghFetch: fetcher(rec), checkLink: ok200 });
    assert.equal(r.oneDayBuild, false);
    assert.match(r.couldNotTell.join(' '), /commits: GitHub answered 502/);
  });

  test('no demo link anywhere is no_live_page', async () => {
    const rec = variant(TS, { readme: '# Thing\n\nRun it locally with `npm start`.\n' });
    const r = await checkRepo(urlOf(TS), { ghFetch: fetcher(rec), checkLink: ok200 });
    assert.deepEqual(r.demoCandidates, []);
    assert.deepEqual(evaluate(null, r).findings.map(f => f.reason), ['no_live_page']);
  });

  test('every demo link dead is no_live_page; a 403 counts as alive but unsure', async () => {
    let r = await checkRepo(urlOf(MB), { ghFetch: fetcher(load(MB)), checkLink: async () => ({ status: 404 }) });
    assert.equal(r.liveLink, null);
    assert.deepEqual(evaluate(null, r).findings.map(f => f.reason), ['no_live_page']);
    r = await checkRepo(urlOf(MB), { ghFetch: fetcher(load(MB)), checkLink: async () => ({ status: 403 }) });
    assert.equal(r.liveLink.unsure, true);
    assert.deepEqual(evaluate(null, r).findings, []);
  });

  test('a page we visited and that loaded counts as live', async () => {
    const r = await checkRepo(urlOf(MB), { ghFetch: fetcher(load(MB)), checkLink: async () => ({ status: 404 }) });
    const page = { url: 'https://swarmdeepsea.github.io/morning-box/', status: 200, firstContentMs: 900, wordsFirstScreen: 40, door: { locked: false, evidence: [] }, links: { checked: 0, dead: [], unsure: 0 }, errors: [], couldNotTell: [] };
    assert.deepEqual(evaluate(page, r).findings, []);
  });

  test('videos, badges and framework docs are not demo links', () => {
    const d = demoLinks([
      '[![build](https://img.shields.io/badge/x-y-green.svg)](https://github.com/a/b/actions)',
      'Watch the [demo video](https://www.youtube.com/watch?v=abc) or [on Loom](https://loom.com/share/x).',
      'Built with [Next.js](https://nextjs.org/docs) and [Vercel](https://vercel.com).',
      '**Live demo:** https://thing.example.app',
    ].join('\n'));
    assert.deepEqual(d.demos.map(x => x.href), ['https://thing.example.app']);
    assert.equal(d.videos.length, 2);
  });

  test('a claim with no proof nearby is unproven_claim; README made-up data is made_up_user', async () => {
    const md = ['# Fast thing', '', 'It answers 40% faster than the old one.', '', '', '', '', 'All users shown in the demo are fictional.', '', '', '', 'Live demo: https://fast.example.app'].join('\n');
    const r = await checkRepo(urlOf(TS), { ghFetch: fetcher(variant(TS, { readme: md })), checkLink: ok200 });
    assert.equal(r.claims.length, 1);
    assert.equal(r.claims[0].supported, false);
    assert.match(r.madeUp, /fictional/);
    assert.deepEqual(evaluate(null, r).findings.map(f => f.reason), ['made_up_user', 'unproven_claim']);
  });
});

describe('claims', () => {
  const tree = ['bench/results.csv', 'test/speed.test.js', 'src/index.js'];
  const one = (md, t = tree) => findClaims(md, t)[0];
  test('what counts as a claim', () => {
    for (const l of ['3x faster than SQLite', 'cuts cost by 62%', '9/10 users finished', '10× cheaper at scale']) assert.equal(isClaimLine(l), true, l);
    for (const l of ['open 24/7', 'released 12/25 2026', 'released 25/12 2026', 'see [docs](https://x.example/100%)', 'width: 100px', 'v2.0 is out']) assert.equal(isClaimLine(l), false, l);
  });
  test('numbers that are settings, ranges, versions or table headers are not claims; results are', () => {
    for (const l of ['| Windows 10/11 | Primary target. |', 'Before any swap, the price must be within 2% of the feed.', '| GitHub activity | 20% | Contribution frequency, repo count |',
      '(1 millisecond = 1/1000 of a second).', 'At **70 % or more** the audience applauds; below that, the dim seats pulse once.', 'charge level 0–100 %. A name must be 1–40 characters.',
      '| Do nothing | 0 / 5 / 0 | 0 / 5 / 0 |', 'A trade that loses more than 1.5% to fees scores lower. Fewer trades than that are skipped.',
      'Each card shows recent accuracy with a marker at the 80% target.', 'Comfort needs 45% wins. The cheaper agent is not chosen over one that covers the job.', 'full size below 2.5%, shrinking to nothing; the more cover people buy, the higher the odds', 'For example, #378 of 12,450 is **Top 3.1%**.'])
      assert.equal(isClaimLine(l), false, l);
    for (const l of ['| **Uncached input + output** | 10,982 | 10,321 | 6.02% fewer |', 'Demo mode reduces serverless costs by 90%+', '88%–94% hit-rate via predictive caching', '62% of users came back', 'Analysis showed that the records were about 72% fraudulent'])
      assert.equal(isClaimLine(l), true, l);
    assert.equal(findClaims('| Model | 80% Cov. | False-Alarm Reduction |\n|---|---|---|\n| v1 | 12 | 3 |', []).length, 0, 'a table header is not a claim');
    assert.equal(findClaims('| Run | Accuracy |\n|---|---|\n| Holdout | 10/12 |', []).length, 1, 'a result row under an accuracy header is a claim');
  });
  test('what does not count as made-up users or data', () => {
    for (const t of ['Verified with real, non-simulated transactions on Base.', 'Its wallet key is generated inside the enclave and never leaves it.', "The demo account's cap is $5 a day.",
      'The optional demo wallet stores its key in the browser.', '- **Social Media Monitoring** – Identify potential fake profiles and brand impersonation.',
      'The review also identifies arithmetic errors and placeholder results.', '| `data/`, `example-prompts/` | Sample data, prompts and screenshots |'])
      assert.equal(findMadeUp(t), null, t);
    for (const t of ['Try seeded accounts with fictional sample files.', 'Deterministic SDK · Synthetic data · No funds', 'The workers, customers and jobs are sample data.', 'All users shown in the demo are fictional.', 'Log in as one of the demo users.'])
      assert.ok(findMadeUp(t), t);
  });
  test('support: a link, or a proof path that exists, within 3 lines', () => {
    assert.equal(one('40% faster\n\n[benchmark](https://github.com/a/b/blob/main/bench.md)').supported, true);
    assert.equal(one('40% faster\nsee bench/results.csv').by, 'path');
    assert.equal(one('40% faster\nsee bench/missing.csv').supported, false, 'path not in the file list');
    assert.equal(one('40% faster\n[the test](test/speed.test.js)').supported, true);
    assert.equal(one('40% faster\n\n\n\n\nsee bench/results.csv').supported, false, 'too far away');
    assert.equal(one('40% faster, [watch](https://youtu.be/x)').supported, false, 'a video is not proof');
    assert.equal(one('40% faster ![badge](https://img.shields.io/badge/a-b-c)').supported, false, 'a badge is not proof');
    assert.equal(one('40% faster, built on [React](https://react.dev)').supported, false, 'framework docs are not proof');
    assert.equal(findClaims('```\n40% faster\n```', tree).length, 0, 'code blocks are skipped');
  });
});

describe('small parts', () => {
  test('parseRepoUrl', () => {
    assert.deepEqual(parseRepoUrl('https://github.com/swarmdeepsea/morning-box'), { owner: 'swarmdeepsea', repo: 'morning-box' });
    assert.deepEqual(parseRepoUrl('https://github.com/a/b.git/tree/main'), { owner: 'a', repo: 'b' });
    for (const u of ['https://gitlab.com/a/b', 'https://github.com/a', 'ftp://github.com/a/b', 'not a url', 'https://github.com/a/b%2e']) assert.equal(parseRepoUrl(u), null, u);
  });
  test('commitStats', () => {
    assert.deepEqual(commitStats([]), { count: 0, first: null, last: null, days: 0, hours: null });
    const s = commitStats(['2026-12-21T07:30:00Z', '2026-12-20T10:00:00Z', 'garbage']);
    assert.equal(s.count, 2);
    assert.equal(s.hours, 21.5);
    assert.equal(s.days, 2);
  });
});

describe('a quoted name is a mention, not a statement', () => {
  test('made-up users: statements still fire', () => {
    for (const t of ['These users are fictional.', 'All customer data is synthetic.', 'We show fake users on the dashboard.', 'Every quote below is a "real" one, but the users are fictional.'])
      assert.ok(findMadeUp(t), t);
  });
  test('made-up users: short quoted names do not', () => {
    for (const t of [
      'The 6 wrong ones: 4 "claims with no proof", 1 "too much to read" and 1 "made-up users".',
      'It flags “sample data” on a page.',
      'The check is called `fake users`.',
      "Kinds: 'demo data' and 'fictional users'.",
      'A finding named ‘synthetic data’ shows here.',
    ]) assert.equal(findMadeUp(t), null, t);
  });
  test('a long quoted passage is still a statement', () => {
    assert.ok(findMadeUp('The footer says "all of the people and companies shown on this page are fictional".'));
  });
  test('unproven claims: statements still fire, quoted names do not', () => {
    assert.equal(isClaimLine('Our model is 40% more accurate than GPT.'), true);
    assert.equal(isClaimLine('It catches lines like "40% more accurate" with no link.'), false);
    assert.equal(isClaimLine('A claim such as `3x faster than SQLite` needs a benchmark.'), false);
    assert.equal(isClaimLine('It said “cuts cost by 62%” and it did.'), false);
  });
});
