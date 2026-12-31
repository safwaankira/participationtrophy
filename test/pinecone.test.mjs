import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher, queryText, OFF_MS, TEXT_CHARS } from '../src/pinecone.mjs';

const flops = { flops: [
  { id: 'mutant', reason: 'locked_door', what: 'a', why: 'b', rule: 'c', contest: 'd' },
  { id: 'stale', reason: 'one_day_build', what: 'a', why: 'b', rule: 'c', contest: 'd' },
  { id: 'lastday', reason: 'one_day_build', what: 'a', why: 'b', rule: 'c', contest: 'd' },
] };
const BASE = 'http://sprite.internal/v1/gateway/pinecone/conn123';

function fake(answer) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return typeof answer === 'function' ? answer(url, init) : answer;
  };
  fn.calls = calls;
  return fn;
}
const ok = hits => new Response(JSON.stringify({ result: { hits }, usage: { read_units: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });

test('happy path: returns the id and score, posts to our index only', async () => {
  const f = fake(ok([{ _id: 'stale', _score: 0.42, fields: { reason: 'one_day_build' } }]));
  const m = createMatcher({ base: BASE, flops, fetch: f });
  assert.deepEqual(await m.closest({ title: 'T', text: 'page words', finding: 'All 4 commits landed within 0.3 hours.' }), { id: 'stale', score: 0.42 });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, `${BASE}/indexes/participationtrophy/records/namespaces/flops/search`);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers.authorization, undefined);
  assert.equal(f.calls[0].body.query.top_k, 1);
  assert.equal(f.calls[0].body.query.inputs.text, 'T\npage words\nAll 4 commits landed within 0.3 hours.');
  assert.equal(m.stats().answered, 1);
});

test('an id that is not in the book is ignored', async () => {
  const m = createMatcher({ base: BASE, flops, fetch: fake(ok([{ _id: 'someone-elses', _score: 0.9 }])) });
  assert.equal(await m.closest('x'), null);
  assert.equal(m.stats().ignored, 1);
  assert.equal(m.stats().answered, 0);
  // and an id whose reason was not asked for is ignored too
  const m2 = createMatcher({ base: BASE, flops, fetch: fake(ok([{ _id: 'mutant', _score: 0.9 }])) });
  assert.equal(await m2.closest('x', { reasons: ['one_day_build'] }), null);
});

test('a timeout returns null and turns Pinecone off', async () => {
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const m = createMatcher({ base: BASE, flops, fetch: fake(slow), timeoutMs: 30 });
  const t = Date.now();
  const hold = setInterval(() => {}, 1000); // AbortSignal.timeout's timer does not keep node alive
  try { assert.equal(await m.closest('x'), null); } finally { clearInterval(hold); }
  assert.ok(Date.now() - t < 1000);
  assert.equal(m.stats().lastError, 'timeout');
  assert.ok(m.stats().offUntil);
});

test('after an error it stays off for 5 minutes, then tries again', async () => {
  let clock = 1_000_000, fail = true;
  const f = fake(() => fail ? new Response('no', { status: 500 }) : ok([{ _id: 'lastday', _score: 0.3 }]));
  const m = createMatcher({ base: BASE, flops, fetch: f, now: () => clock });
  assert.equal(await m.closest('x'), null);
  assert.equal(m.stats().lastError, 'status 500');
  fail = false;
  clock += OFF_MS - 1;
  assert.equal(await m.closest('x'), null);
  assert.equal(f.calls.length, 1, 'no call while off');
  clock += 1;
  assert.deepEqual(await m.closest('x'), { id: 'lastday', score: 0.3 });
  assert.equal(f.calls.length, 2);
  const s = m.stats();
  assert.equal(s.answered, 1); assert.equal(s.errors, 1); assert.equal(s.skippedWhileOff, 1); assert.equal(s.fallbacks, 2);
});

test('a network error or bad JSON is null, never a throw', async () => {
  const m = createMatcher({ base: BASE, flops, fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await m.closest('x'), null);
  const m2 = createMatcher({ base: BASE, flops, fetch: async () => new Response('not json', { status: 200 }) });
  assert.equal(await m2.closest('x'), null);
  const m3 = createMatcher({ base: '', flops, fetch: async () => { throw new Error('must not be called'); } });
  assert.equal(await m3.closest('x'), null);
});

test('the reason filter is sent only when asked', async () => {
  const f = fake(() => ok([{ _id: 'stale', _score: 0.4 }]));
  const m = createMatcher({ base: BASE, flops, fetch: f });
  await m.closest('x');
  await m.closest('x', { reasons: [] });
  await m.closest('x', { reasons: ['one_day_build'] });
  assert.equal(f.calls[0].body.query.filter, undefined);
  assert.equal(f.calls[1].body.query.filter, undefined);
  assert.deepEqual(f.calls[2].body.query.filter, { reason: { $in: ['one_day_build'] } });
});

test('page text never lands in a URL, and is cut to the first 1200 characters', async () => {
  const f = fake(() => ok([{ _id: 'stale', _score: 0.4 }]));
  const m = createMatcher({ base: BASE, flops, fetch: f });
  const secret = 'ZZSECRETWORDZZ ?q=1&x=/../indexes/other-index/';
  const long = secret + ' ' + 'word '.repeat(1000) + 'TAILMARKER';
  await m.closest({ title: secret, text: long, finding: secret }, { reasons: ['one_day_build'] });
  await m.closest(long);
  for (const c of f.calls) {
    assert.equal(c.url, `${BASE}/indexes/participationtrophy/records/namespaces/flops/search`);
    assert.ok(!c.url.includes('ZZSECRET'));
    assert.ok(!JSON.stringify(c.init.headers).includes('ZZSECRET'));
    assert.ok(!c.body.query.inputs.text.includes('TAILMARKER'));
  }
  assert.ok(queryText({ text: long }).length <= TEXT_CHARS);
});
