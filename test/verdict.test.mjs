// Verdict: severity order, no findings means no trophy, couldn't tell never becomes a finding,
// and checkLine throws out anything a model could have made up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FIX, FIX_ASLEEP } from '../src/shop.mjs';
import { evaluate, findings, verdict, checkLine, copiesExample, CLERK_EXAMPLES, template, cleanLine, pickFlop, ORDER, THRESHOLDS, FLOP_POOL, DEFAULT_TITLES, isDefaultTitle } from '../src/verdict.mjs';

const flops = JSON.parse(fs.readFileSync(new URL('../data/flops.json', import.meta.url), 'utf8'));
const cleanPage = (over = {}) => ({
  url: 'https://thing.example.app/', finalUrl: 'https://thing.example.app/', ok: true, status: 200, title: 'Thing',
  firstContentMs: 900, firstContentRuns: [900], wordsFirstScreen: 40, emptyAt10s: false,
  door: { locked: false, evidence: [], waysIn: [] }, links: { checked: 4, dead: [], unsure: 0 },
  madeUp: null, text: 'Thing does a thing.', errors: [], couldNotTell: [], refused: null, notJudged: null,
  phone: { scrollWidth: 390, innerWidth: 390, sideways: false }, meta: { ogImage: '/og.png', twitterImage: null, ogTitle: true, settled: true }, ...over,
});
const repoOk = (over = {}) => ({
  ok: true, fork: false, commits: { count: 3, hours: 5, days: 1, first: 'a', last: 'b', capped: false }, oneDayBuild: true,
  demoCandidates: [], liveChecked: false, liveLink: null, homepage: null, claims: [{ line: '40% faster', lineNo: 3, supported: false }],
  madeUp: 'All users are fictional.', couldNotTell: [], ...over,
});
const reasons = (p, r) => findings(p, r).map(f => f.reason);

describe('severity order', () => {
  test('every page and repo finding at once comes out in SPEC order', () => {
    const page = cleanPage({ firstContentMs: 6200, firstContentRuns: [7000, 6200], wordsFirstScreen: 240, madeUp: 'The reviews are sample data.',
      door: { locked: true, evidence: ['password field', 'Sign in'], waysIn: [] }, links: { checked: 5, dead: [{ href: 'https://thing.example.app/x', text: 'x', status: 404 }], unsure: 0 } });
    const got = reasons(page, repoOk());
    assert.deepEqual(got, ['locked_door', 'slow', 'too_much_to_read', 'missing_piece', 'one_day_build', 'made_up_user', 'unproven_claim']);
    assert.deepEqual(got, ORDER.filter(r => got.includes(r)), 'same order as ORDER');
  });
  test('a broken page hides the checks that need a loaded page', () => {
    const page = cleanPage({ status: 503, ok: false, wordsFirstScreen: 400, door: { locked: true, evidence: ['Sign in'] }, links: { checked: 2, dead: [{ href: 'https://x.example/a', status: 404 }], unsure: 0 } });
    const e = evaluate(page, null);
    assert.deepEqual(e.findings.map(f => f.reason), ['broken_page']);
    assert.match(e.findings[0].say, /503/);
    for (const k of ['locked_door', 'slow', 'too_much_to_read', 'missing_piece']) assert.equal(e.checked.find(c => c.check === k).result, 'not run', k);
  });
  test('the trophy reason is the most severe finding', () => {
    const v = verdict(cleanPage({ wordsFirstScreen: 300, firstContentMs: 8000, firstContentRuns: [8000, 8100] }), null, { flops });
    assert.equal(v.trophy.reason, 'slow');
  });
  test('broken_page forms: HTTP error, no response, no DNS, empty at 10 s', () => {
    assert.match(findings(cleanPage({ status: 404 }), null)[0].say, /HTTP 404/);
    assert.match(findings(cleanPage({ status: null, errors: ['no response in 20 s'] }), null)[0].say, /No response in 20 seconds/);
    assert.match(findings(cleanPage({ status: null, errors: ['the address does not resolve'] }), null)[0].say, /does not resolve/);
    assert.match(findings(cleanPage({ emptyAt10s: true, firstContentMs: null }), null)[0].say, /empty after 10 seconds/);
  });
});

describe('thresholds', () => {
  test(`slow fires only above ${THRESHOLDS.slowMs} ms`, () => {
    assert.deepEqual(reasons(cleanPage({ firstContentMs: 5000 }), null), []);
    assert.deepEqual(reasons(cleanPage({ firstContentMs: 5001 }), null), ['slow']);
  });
  test(`too_much_to_read fires only above ${THRESHOLDS.wordsFirstScreen} words`, () => {
    assert.deepEqual(reasons(cleanPage({ wordsFirstScreen: 180 }), null), []);
    assert.deepEqual(reasons(cleanPage({ wordsFirstScreen: 181 }), null), ['too_much_to_read']);
  });
});

describe('no findings, no trophy', () => {
  test('a clean page gets no trophy and a clean line', () => {
    const v = verdict(cleanPage(), null, { flops });
    assert.equal(v.trophy, null);
    assert.deepEqual(v.findings, []);
    assert.ok([cleanLine(0), cleanLine(1)].includes(v.clerk));
  });
  test('nothing at all to judge gets no trophy', () => {
    assert.equal(verdict(null, null, { flops }).trophy, null);
  });
});

describe("couldn't tell never becomes a finding", () => {
  test('a refused page, even with bad-looking fields', () => {
    const page = cleanPage({ refused: 'IP address instead of a host name', status: 500, emptyAt10s: true, wordsFirstScreen: 999, madeUp: 'fake users' });
    const e = evaluate(page, null);
    assert.deepEqual(e.findings, []);
    for (const k of ['broken_page', 'locked_door', 'slow', 'too_much_to_read', 'missing_piece']) assert.equal(e.checked.find(c => c.check === k).result, "couldn't tell", k);
  });
  test('a page not judged for a reason on our side (proxy, certificates)', () => {
    const page = cleanPage({ notJudged: 'the Sprite egress proxy refused the request', status: null, errors: ['could not load'] });
    assert.deepEqual(findings(page, null), []);
    assert.equal(verdict(page, null, { flops }).trophy, null);
  });
  test('unsure links, unknown first content, unknown word count', () => {
    const e = evaluate(cleanPage({ firstContentMs: null, wordsFirstScreen: null, links: { checked: 6, dead: [], unsure: 6 } }), null);
    assert.deepEqual(e.findings, []);
    assert.equal(e.checked.find(c => c.check === 'slow').result, "couldn't tell");
    assert.equal(e.checked.find(c => c.check === 'too_much_to_read').result, "couldn't tell");
  });
  test('a repo we could not read', () => {
    assert.deepEqual(findings(null, { ok: false, private: true, couldNotTell: ['repo is private or missing'] }), []);
  });
  test('demo links found but not checked is not no_live_page', () => {
    const e = evaluate(null, repoOk({ oneDayBuild: false, claims: [], madeUp: null, demoCandidates: ['https://a.example'], liveChecked: false }));
    assert.deepEqual(e.findings, []);
    assert.equal(e.checked.find(c => c.check === 'no_live_page').result, "couldn't tell");
  });
});

describe('verdict lines', () => {
  const page = cleanPage({ status: 500, ok: false, title: 'Moonshot' });
  test('a model line that passes checkLine is used', () => {
    const v = verdict(page, null, { flops, lines: { award: 'BEST 500 IN TOWN', clerk: 'It answered 500. Moonshot deserves a page that opens.' } });
    assert.equal(v.trophy.award, 'BEST 500 IN TOWN');
    assert.equal(v.trophy.source, 'model');
  });
  test('a model line with an invented number falls back to the template', () => {
    const v = verdict(page, null, { flops, lines: { award: 'BEST 404 IN TOWN', clerk: 'Nine out of 10 judges left.' } });
    assert.equal(v.trophy.source, 'template');
    assert.equal(v.trophy.award, template('broken_page', v.trophy.evidence).award);
  });
  test('from three options, the first passing award and the first passing clerk line are used, independently', () => {
    const options = [
      { award: 'BEST 404 IN TOWN', clerk: 'Nine out of 10 judges left.' },          // award and clerk both invent a number
      { award: 'BEST ERROR PAGE IN TOWN', clerk: 'Loved by Gerald.' },               // award passes, clerk invents a name
      { award: 'BEST PAGE THAT FELL OVER', clerk: 'It answered 500. Judges leave.' },  // both pass, only the clerk line is needed
    ];
    const v = verdict(page, null, { flops, lines: { options } });
    assert.equal(v.trophy.award, 'BEST ERROR PAGE IN TOWN');
    assert.equal(v.clerk, 'It answered 500. Judges leave.');
    assert.equal(v.trophy.source, 'model');
  });
  test("ENGRAVE=clerk keeps the written award and uses only the model's clerk line", () => {
    const options = [{ award: 'BEST ERROR PAGE IN TOWN', clerk: 'It answered 500. Judges leave.' }];
    const v = verdict(page, null, { flops, lines: { options }, engrave: 'clerk' });
    assert.equal(v.trophy.award, template('broken_page', v.trophy.evidence).award);
    assert.equal(v.clerk, 'It answered 500. Judges leave.');
  });
  test('the copy guard: a line that repeats a style example is not used', () => {
    assert.equal(copiesExample('Judges don’t sign in. They leave.'), true, 'curly quote, same words');
    assert.equal(copiesExample('  judges DON\'T sign in... they leave '), true, 'normalised equality');
    assert.equal(copiesExample('It answered 404. I have engraved plaques for better error pages'), true);
    assert.equal(copiesExample('It answered 500. I have engraved plaques for better error pages.'), true, 'over 70% word overlap');
    assert.equal(copiesExample('Nobody reads that many words before they see it work.'), true);
    assert.equal(copiesExample('It answered 500. The page should have stayed in bed.'), false);
    assert.equal(copiesExample('Two hundred words and the product still has not shown up.'), false);
  });
  test('clerk options: copies and a second "engraved plaques" are skipped, the first passing line wins', () => {
    const options = [
      { clerk: 'Judges don\'t sign in. They leave.' },                         // copies an example
      { clerk: 'The server fell over. I have engraved plaques for sturdier things.' }, // first "engraved plaques": allowed
      { clerk: 'Nine out of 10 judges left.' },
    ];
    let v = verdict(page, null, { flops, lines: { options }, engrave: 'clerk' });
    assert.equal(v.clerk, 'The server fell over. I have engraved plaques for sturdier things.');
    const twice = [
      { clerk: 'I have engraved plaques for Gerald.' },                       // fails checkLine (name) but uses the phrase
      { clerk: 'The server fell over. I have engraved plaques for sturdier things.' }, // second use of the phrase: skipped
      { clerk: 'It answered 500. The page should have stayed in bed.' },
    ];
    v = verdict(page, null, { flops, lines: { options: twice }, engrave: 'clerk' });
    assert.equal(v.clerk, 'It answered 500. The page should have stayed in bed.');
    v = verdict(page, null, { flops, lines: { options: [{ clerk: 'Judges don\'t sign in. They leave.' }] }, engrave: 'clerk' });
    assert.equal(v.clerk, template('broken_page', v.trophy.evidence).clerk, 'nothing passes: the written line');
    assert.equal(v.trophy.source, 'template');
  });
  test('the clerk options may be plain strings', () => {
    const v = verdict(page, null, { flops, lines: { options: ['It answered 500. The page should have stayed in bed.'] }, engrave: 'clerk' });
    assert.equal(v.clerk, 'It answered 500. The page should have stayed in bed.');
  });
  test('the closest loss has the same reason', () => {
    for (const r of ['slow', 'one_day_build', 'broken_page']) {
      const f = pickFlop(r, 'a page that took ages to load', flops);
      assert.ok(f, r);
      assert.equal(f.reason, r);
    }
    assert.equal(pickFlop('no_such_reason', 'x', flops), null);
  });
});

describe('checkLine', () => {
  const ev = { evidence: { status: 500, url: 'https://moonshot.example.app/' }, say: 'The page answered HTTP 500.' };
  const why = (line, opts) => checkLine(line, ev, opts).problems.join(' | ');
  test('each rejection reason', () => {
    assert.match(why(''), /^empty/);
    assert.match(why('x'.repeat(141)), /longer than 140/);
    assert.match(why('A'.repeat(35), { kind: 'award' }), /longer than 34/);
    assert.match(why('It broke.\u0007'), /control characters/);
    assert.match(why('It broke!'), /exclamation mark/);
    assert.match(why('It answered 503.'), /number not in evidence: 503/);
    assert.match(why('Ninety users and 12 judges left.'), /number not in evidence: 12/);
    assert.match(why('Try https://other.example.com instead.'), /link not in evidence/);
    assert.match(why('Ship it on vercel.app next time.'), /link not in evidence: vercel\.app/);
    assert.match(why('Even Vercel would not host this.'), /name not in evidence: Vercel/);
    assert.match(why('VITALIK WOULD NOT CLICK', { kind: 'award' }), /name not in evidence: VITALIK/);
    assert.match(why('OpenAI built a better one.'), /name not in evidence: OpenAI/);
    assert.match(why('A stupid page.'), /insult: stupid/);
  });
  test('words from the evidence and the title are allowed', () => {
    assert.equal(checkLine('Moonshot answered 500.', ev, { title: 'Moonshot' }).ok, true);
    assert.equal(checkLine('See https://moonshot.example.app/ answer 500.', ev).ok, true);
    assert.equal(checkLine('ONE NIGHT ONLY!', ev, { kind: 'award' }).ok, true, 'awards may shout');
  });
  test('every written award and clerk line passes with its own evidence', () => {
    const EV = {
      broken_page: [{ status: 500 }, { emptyAtSeconds: 10 }, { error: 'no response' }],
      locked_door: [{ evidence: ['password field', 'Sign in'] }],
      slow: [{ firstContentMs: 6200, seconds: '6.2' }],
      too_much_to_read: [{ words: 242, limit: 180 }],
      missing_piece: [{ dead: [{ href: 'https://a.example/x', status: 404 }], count: 1, checked: 5, href: 'https://a.example/x', status: 404 }],
      no_live_page: [{ homepage: null, tried: [] }],
      one_day_build: [{ commits: 3, hours: 21.5 }, { commits: 1, hours: 0 }],
      made_up_user: [{ quote: 'All users are fictional.' }],
      unproven_claim: [{ claim: '40% faster', lineNo: 3 }],
      sideways_scroll: [{ tooWidePx: 220, scrollWidth: 610, innerWidth: 390 }],
      default_title: [{ title: 'Vite + React' }, { title: '' }, { title: 'My Google AI Studio App' }],
      no_preview: [{ lookedFor: ['og:image', 'twitter:image'], ogTitle: false }],
    };
    let n = 0;
    for (const [reason, list] of Object.entries(EV)) for (const e of list) for (const v of [0, 1]) {
      const t = template(reason, e, v);
      const a = checkLine(t.award, { evidence: e }, { kind: 'award' });
      const c = checkLine(t.clerk, { evidence: e }, { kind: 'clerk' });
      assert.ok(a.ok, `${reason}/${v} award "${t.award}": ${a.problems}`);
      assert.ok(c.ok, `${reason}/${v} clerk "${t.clerk}": ${c.problems}`);
      n++;
    }
    assert.ok(n >= 28);
    for (const r of ['sideways_scroll', 'default_title', 'no_preview']) for (const v of [0, 1]) {
      const t = template(r, { tooWidePx: 220, title: 'Vite App' }, v);
      assert.ok(t.award.length <= 34 && t.clerk.length <= 140 && !t.clerk.includes('!'), r);
    }
    for (const v of [0, 1]) assert.ok(checkLine(cleanLine(v), {}).ok, cleanLine(v));
  });
});

describe('smaller findings', () => {
  const wide = { phone: { scrollWidth: 610, innerWidth: 390, sideways: true } };
  test('they sit below all nine, in this order', () => {
    assert.deepEqual(ORDER.slice(-3), ['sideways_scroll', 'default_title', 'no_preview']);
    const page = cleanPage({ ...wide, title: 'Vite App', meta: { ogImage: null, twitterImage: null, ogTitle: false, settled: true }, madeUp: 'All users are fictional.' });
    assert.deepEqual(reasons(page, null), ['made_up_user', 'sideways_scroll', 'default_title', 'no_preview']);
  });
  test('a page with nothing big wrong can still earn a trophy for them', () => {
    const v = verdict(cleanPage({ ...wide }), null, { flops });
    assert.equal(v.trophy.reason, 'sideways_scroll');
    assert.equal(v.trophy.evidence.tooWidePx, 220);
    assert.equal(v.trophy.flop.id !== undefined, true);
  });
  test('sideways needs the real-scroll flag, not just a wide measure', () => {
    assert.deepEqual(reasons(cleanPage({ phone: { scrollWidth: 610, innerWidth: 390, sideways: false } }), null), []);
  });
  test("couldn't tell: no phone measure, head never settled, page not loaded", () => {
    let e = evaluate(cleanPage({ phone: null, title: 'Vite App', meta: { ogImage: null, twitterImage: null, ogTitle: false, settled: false } }), null);
    assert.deepEqual(e.findings, []);
    for (const k of ['sideways_scroll', 'default_title', 'no_preview']) assert.equal(e.checked.find(c => c.check === k).result, "couldn't tell", k);
    e = evaluate(cleanPage({ phone: null, meta: null }), null);
    assert.deepEqual(e.findings, []);
    e = evaluate(cleanPage({ ...wide, status: 500, title: '', meta: { ogImage: null, settled: true } }), null);
    assert.deepEqual(e.findings.map(f => f.reason), ['broken_page']);
    e = evaluate(cleanPage({ ...wide, refused: 'IP address instead of a host name' }), null);
    assert.deepEqual(e.findings, []);
  });
  test('default titles: exact list, case-insensitive after trim, nothing else', () => {
    assert.equal(DEFAULT_TITLES.length, 20);
    for (const t of DEFAULT_TITLES) { assert.equal(isDefaultTitle(t), true, t); assert.equal(isDefaultTitle(`  ${t.toUpperCase()} `), true, t); }
    assert.equal(isDefaultTitle(null), true, 'no title');
    for (const t of ['Morning Box', 'Vite App Store', 'Home Depot deals', 'Documents', 'My Apps', 'React App Builder']) assert.equal(isDefaultTitle(t), false, t);
    assert.deepEqual(reasons(cleanPage({ title: 'Home' }), null), ['default_title']);
    assert.deepEqual(reasons(cleanPage({ title: 'Homework Helper' }), null), []);
  });
  test('og:image or twitter:image is enough; the evidence says what was looked for', () => {
    assert.deepEqual(reasons(cleanPage({ meta: { ogImage: null, twitterImage: '/t.png', ogTitle: false, settled: true } }), null), []);
    const f = findings(cleanPage({ meta: { ogImage: null, twitterImage: null, ogTitle: true, settled: true } }), null);
    assert.deepEqual(f[0].evidence, { lookedFor: ['og:image', 'twitter:image'], ogTitle: true });
  });
  test('their closest loss comes from the wrong_first_impression pool', () => {
    for (const r of ['sideways_scroll', 'default_title', 'no_preview']) {
      assert.equal(FLOP_POOL[r], 'wrong_first_impression');
      const f = pickFlop(r, 'a phone page', flops);
      assert.ok(f, r);
      assert.equal(f.reason, 'wrong_first_impression');
    }
  });
});

describe('sleeping host', () => {
  const asleep = { url: 'https://a.example', finalUrl: 'https://a.example/', status: 503, asleep: 'SERVICE WAKING UP ...', errors: [], couldNotTell: [], links: { checked: 0, dead: [], unsure: 0 }, door: { locked: false, evidence: [] }, meta: { settled: true }, title: 'Application loading', wordsFirstScreen: 20, firstContentMs: 900 };
  test('a "waking up" page is slow, never broken_page, and the app counts as live', () => {
    const repo = { ok: true, commits: { count: 40, hours: 300, days: 9 }, claims: [], demoCandidates: [], liveChecked: true, liveLink: null };
    const e = evaluate(asleep, repo);
    assert.deepEqual(e.findings.map(f => f.reason), ['slow']);
    assert.equal(e.findings[0].evidence.asleep, 'SERVICE WAKING UP ...');
    assert.equal(e.checked.find(c => c.check === 'no_preview').result, "couldn't tell");
    assert.equal(e.checked.find(c => c.check === 'no_live_page').result, 'passed');
    for (const v of [0, 1]) assert.ok(!/undefined/.test(template('slow', e.findings[0].evidence, v).clerk));
  });
});

describe('written clerk lines', () => {
  const EV = { broken_page: [{ status: 500 }, { emptyAtSeconds: 10 }, {}], locked_door: [{ evidence: ['Sign in'] }], slow: [{ seconds: 7.2 }, { asleep: true, seconds: 9 }], too_much_to_read: [{ words: 240 }], missing_piece: [{ count: 2, checked: 15, status: 404 }], no_live_page: [{}], one_day_build: [{ commits: 1, hours: 0 }, { commits: 48, hours: 9.4 }], made_up_user: [{}], unproven_claim: [{}], sideways_scroll: [{ tooWidePx: 40 }], default_title: [{ title: 'Vite App' }, {}], no_preview: [{}] };
  const runs = s => { const w = s.toLowerCase().match(/[a-z']+/g) || []; return new Set(w.slice(3).map((x, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]} ${x}`)); };
  test('every one passes checkLine and shares no four-word run with the fix box', () => {
    for (const [reason, list] of Object.entries(EV)) for (const e of list) for (const v of [0, 1]) {
      const t = template(reason, e, v);
      assert.ok(checkLine(t.clerk, [e]).ok, `${reason} ${v}: ${t.clerk}`);
      const fix = runs(e.asleep ? FIX_ASLEEP : FIX[reason]);
      assert.ok(![...runs(t.clerk)].some(r => fix.has(r)), `${reason} ${v} repeats the fix: ${t.clerk}`);
    }
  });
});
