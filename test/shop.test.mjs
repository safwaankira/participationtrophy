import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShop, FIX, visitorAddress, describeHeaders } from '../src/shop.mjs';
import { publicGitHub, askClerk, MODEL_TIMEOUT_MS, MODEL, deepseekCost } from '../src/connectors.mjs';
import { nightRun } from '../src/nightly.mjs';
import { ORDER } from '../src/verdict.mjs';

const flops = JSON.parse(fs.readFileSync(new URL('../data/flops.json', import.meta.url)));
const PAGE = { url: 'https://a.example/', finalUrl: 'https://a.example/', status: 200, title: 'Thing', firstContentMs: 400, wordsFirstScreen: 50, emptyAt10s: false, door: { locked: false, evidence: [], waysIn: [] }, links: { checked: 3, dead: [], unsure: 0 }, madeUp: null, text: '', shots: ['x'], errors: [], couldNotTell: [], refused: null };
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function setup({ page = {}, driver = {}, ...opts } = {}) {
  const calls = [];
  const d = { kind: 'fake', hire: async n => { calls.push(['hire', n]); }, visit: async n => { calls.push(['visit', n]); return { ...PAGE, ...page }; }, photo: async () => JPG, fire: async n => { calls.push(['fire', n]); }, ...driver };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-'));
  const shop = createShop({ driver: d, github: async () => ({ status: 404, body: null }), dataDir, flops, check: async u => ({ ok: true, url: new URL(u) }), ...opts });
  return { shop, calls, dataDir };
}
async function finish(shop, id) { for (let i = 0; i < 400; i++) { const j = shop.load(id); if (j.state === 'done' || j.state === 'failed') return j; await new Promise(r => setTimeout(r, 5)); } throw new Error('never finished'); }

test('a wordy page gets the matching trophy, the fix and two photos', async () => {
  const { shop } = setup({ page: { wordsFirstScreen: 300 } });
  const r = await shop.inspect('https://a.example/', '1.1.1.1');
  assert.equal(r.status, 202);
  const j = await finish(shop, r.body.id);
  assert.equal(j.trophy.reason, 'too_much_to_read');
  assert.equal(j.trophy.flop.topper !== undefined, true);
  assert.equal(j.fix, FIX.too_much_to_read);
  assert.equal(j.shots.length, 2);
  assert.ok(j.steps.every(s => Number.isFinite(s.ms)));
  assert.ok(j.steps.some(s => s.label === 'Started a fresh judge Sprite') && j.steps.some(s => s.label === 'Destroyed the judge Sprite'), 'step labels name the Sprite');
});

test('a clean page gets no trophy', async () => {
  const { shop } = setup();
  const j = await finish(shop, (await shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal(j.trophy, null); assert.equal(j.fix, null); assert.ok(j.clerk);
});

test('the judge is let go even when the visit blows up', async () => {
  const { shop, calls } = setup({ driver: { visit: async () => { throw new Error('boom'); } } });
  const j = await finish(shop, (await shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal(j.state, 'failed');
  assert.equal(calls.filter(c => c[0] === 'fire').length, 1);
  const p = shop.proof(); assert.equal(p.judgesHired, 1); assert.equal(p.judgesLetGo, 1);
});

test('judges never share the name prefix that opens the connectors', async () => {
  const { shop, calls } = setup();
  await finish(shop, (await shop.inspect('https://a.example/', 'x')).body.id);
  assert.match(calls[0][1], /^visit-[0-9a-f]{10}$/);
});

test('hourly limit per visitor, and other visitors are not affected', async () => {
  const { shop } = setup({ limits: { perHour: 2 } });
  for (let i = 0; i < 2; i++) await finish(shop, (await shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal((await shop.inspect('https://a.example/', 'x')).status, 429);
  assert.equal((await shop.inspect('https://a.example/', 'y')).status, 202);
});

test('daily limit', async () => {
  const { shop } = setup({ limits: { perDay: 1 } });
  await finish(shop, (await shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal((await shop.inspect('https://a.example/', 'y')).status, 429);
});

test('never more than two judges out at once, and a full queue says so', async () => {
  let out = 0, most = 0; const gates = [];
  const { shop } = setup({ limits: { waiting: 1, perHour: 99 }, driver: { visit: async () => { out++; most = Math.max(most, out); await new Promise(r => gates.push(r)); out--; return PAGE; } } });
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await shop.inspect('https://a.example/', String(i))).body.id);
  assert.equal((await shop.inspect('https://a.example/', '9')).status, 503);
  const t = setInterval(() => gates.splice(0).forEach(g => g()), 5);
  for (const id of ids) await finish(shop, id);
  clearInterval(t);
  assert.equal(most, 2);
});

test('private and internal addresses are refused before a judge is hired', async () => {
  const { checkUrl } = await import('../judge/urlcheck.mjs');
  const { shop, calls } = setup({ check: checkUrl });
  for (const u of ['http://169.254.169.254/', 'http://localhost/', 'http://sprite.internal/v1/gateway/list', 'file:///etc/passwd', 'http://2130706433/', 'nonsense']) assert.equal((await shop.inspect(u, u)).status, 400, u);
  assert.equal(calls.length, 0);
});

test('model lines that invent a number are thrown out, honest ones are kept, spend is counted', async () => {
  const bad = setup({ page: { wordsFirstScreen: 300 }, ask: async () => ({ award: 'BEST 9000 WORDS', clerk: 'Loved by 41 percent of judges.', usd: 0.001 }) });
  const j1 = await finish(bad.shop, (await bad.shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal(j1.trophy.source, 'template'); assert.ok(!j1.trophy.award.includes('9000'));
  const good = setup({ page: { wordsFirstScreen: 300 }, ask: async () => ({ award: 'MOST WORDS BEFORE HELLO', clerk: 'I stopped reading before the first button.', usd: 0.001 }) });
  const j2 = await finish(good.shop, (await good.shop.inspect('https://a.example/', 'x')).body.id);
  assert.equal(j2.trophy.source, 'model'); assert.equal(good.shop.proof().modelSpendUsd, 0.001);
});

test('at the spend cap the model is not asked again', async () => {
  let asked = 0;
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, limits: { spendUsd: 0.01 }, ask: async () => { asked++; return { award: '', clerk: '', usd: 0.01 }; } });
  for (let i = 0; i < 3; i++) await finish(shop, (await shop.inspect('https://a.example/', String(i))).body.id);
  assert.equal(asked, 1);
});

test('a private repo looks exactly like a missing one', async () => {
  const asked = [];
  const gh = publicGitHub(async p => { asked.push(p); return p === '/repos/me/secret' ? { status: 200, body: { private: true, visibility: 'private', homepage: 'https://x.example' } } : { status: 200, body: { content: 'c2VjcmV0' } }; });
  assert.deepEqual(await gh('/repos/me/secret'), { status: 404, body: null });
  assert.deepEqual(await gh('/repos/me/secret/readme'), { status: 404, body: null });
  assert.deepEqual(asked, ['/repos/me/secret']);
  assert.equal((await gh('/user')).status, 404);
  assert.equal((await gh('/repos/me/../../user')).status, 404);
});

test('a public repo is readable', async () => {
  const gh = publicGitHub(async p => ({ status: 200, body: p.endsWith('/readme') ? { content: 'aGk=' } : { private: false } }));
  assert.equal((await gh('/repos/me/open/readme')).body.content, 'aGk=');
});

test('slips older than a day are thrown away with their photos', async () => {
  let t = Date.now();
  const { shop, dataDir } = setup({ now: () => t });
  const id = (await shop.inspect('https://a.example/', 'x')).body.id; await finish(shop, id);
  assert.ok(fs.existsSync(path.join(dataDir, 'shots', id)));
  t += 25 * 36e5; await shop.sweep();
  assert.equal(shop.load(id), null); assert.ok(!fs.existsSync(path.join(dataDir, 'shots', id)));
});

test('the visitor address is never written down', async () => {
  const { shop, dataDir } = setup();
  await finish(shop, (await shop.inspect('https://a.example/', '203.0.113.77')).body.id);
  for (const f of ['shop.db', 'shop.db-wal']) if (fs.existsSync(path.join(dataDir, f))) assert.ok(!fs.readFileSync(path.join(dataDir, f)).includes('203.0.113.77'));
});

test('the night shift notices what changed', async () => {
  const page = { wordsFirstScreen: 300 };
  const { shop, dataDir } = setup({ driver: { visit: async () => ({ ...PAGE, ...page }) } });
  const list = path.join(dataDir, 'mine.json'); fs.writeFileSync(list, JSON.stringify([{ name: 'Mine', url: 'https://a.example/' }]));
  const a = await nightRun(shop, list); assert.equal(a.visits[0].change, null); assert.match(a.line, /1 is heading for a trophy: Mine/);
  await new Promise(r => setTimeout(r, 3)); page.wordsFirstScreen = 40;
  const b = await nightRun(shop, list); assert.equal(b.visits[0].change, 'fixed'); assert.match(b.line, /^Visited 1 of my own projects\. Nothing to engrave\. It opens the live pages only, not the code\.$/);
});

test('every finding has a fix', () => { for (const r of ORDER) assert.ok(FIX[r], r); });

test('visitor address trusts only the one configured header, and only its last entry', () => {
  const sock = '10.1.2.3';
  // nothing configured: headers a visitor can type are ignored
  assert.equal(visitorAddress({ 'x-forwarded-for': '1.1.1.1', 'fly-client-ip': '2.2.2.2' }, sock, ''), sock);
  // configured: a proxy that appends puts the real address last, so a typed first entry changes nothing
  assert.equal(visitorAddress({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, sock, 'x-forwarded-for'), '203.0.113.9');
  assert.equal(visitorAddress({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, sock, 'X-Forwarded-For'), '203.0.113.9');
  // other headers stay ignored, a missing or repeated header falls back to the socket
  assert.equal(visitorAddress({ 'fly-client-ip': '2.2.2.2' }, sock, 'x-forwarded-for'), sock);
  assert.equal(visitorAddress({ 'x-forwarded-for': ['1.1.1.1', '2.2.2.2'] }, sock, 'x-forwarded-for'), sock);
  assert.equal(visitorAddress({ 'x-forwarded-for': ' , ' }, sock, 'x-forwarded-for'), sock);
});

test('a model with no credit (402/403) is skipped for 30 minutes, with no Engraving step', async () => {
  let t = 1_800_000_000_000, asked = 0;
  const ask = async () => { asked++; throw Object.assign(new Error('model answered 403'), { status: 403 }); };
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, ask, now: () => t });
  const a = await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(asked, 1); assert.equal(a.state, 'done'); assert.ok(a.trophy.award);
  t += 29 * 60000;
  const b = await finish(shop, (await shop.inspect('https://a.example/', 'b')).body.id);
  assert.equal(asked, 1); assert.equal(b.state, 'done'); assert.ok(b.trophy.award);
  assert.ok(!b.steps.some(s => /Engrav/.test(s.label)), 'no Engraving step while the model is out of credit');
  t += 2 * 60000;
  await finish(shop, (await shop.inspect('https://a.example/', 'c')).body.id);
  assert.equal(asked, 2);
});

test('other model failures are not remembered', async () => {
  let asked = 0;
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, ask: async () => { asked++; throw Object.assign(new Error('model answered 500'), { status: 500 }); } });
  await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  await finish(shop, (await shop.inspect('https://a.example/', 'b')).body.id);
  assert.equal(asked, 2);
});

test('the model call gives up within 5 s and reports the status it got', async () => {
  assert.ok(MODEL_TIMEOUT_MS <= 5000);
  const ans = { reason: 'slow', say: 's', evidence: [], title: 't' };
  const e = await askClerk(ans, { connection: 'c', fetchImpl: async () => new Response('{}', { status: 402 }) }).catch(x => x);
  assert.equal(e.status, 402);
  const t0 = Date.now();
  const hang = (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(o.signal.reason)));
  const keep = setTimeout(() => {}, 2000); // AbortSignal.timeout does not hold the event loop open
  const h = await askClerk(ans, { connection: 'c', fetchImpl: hang, timeoutMs: 50 }).catch(x => x);
  clearTimeout(keep);
  assert.equal(h.name, 'TimeoutError'); assert.ok(Date.now() - t0 < 1000);
  assert.equal(await askClerk(ans, { connection: '' }), null);
});

test('the engraving asks deepseek-v4-pro for three options as JSON without thinking, priced from usage at peak rates', async () => {
  let sent, url;
  const fetchImpl = async (u, o) => { url = u; sent = JSON.parse(o.body); return new Response(JSON.stringify({
    choices: [{ message: { content: '{"options":[{"award":"MOST WORDS BEFORE HELLO","clerk":"Nobody reads that many."},{"award":"A","clerk":"B"},{"award":"C","clerk":"D"},{"award":"E","clerk":"F"}]}' } }],
    usage: { prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 2000, completion_tokens: 100 } }), { status: 200 }); };
  const r = await askClerk({ reason: 'too_much_to_read', say: 's', evidence: [], title: 't' }, { connection: 'ds', fetchImpl });
  assert.match(url, /\/v1\/gateway\/custom_api\/ds\/chat\/completions$/);
  assert.equal(sent.model, MODEL); assert.equal(MODEL, 'deepseek-v4-pro');
  assert.deepEqual(sent.thinking, { type: 'disabled' });
  assert.deepEqual(sent.response_format, { type: 'json_object' });
  assert.ok(sent.max_tokens <= 300);
  assert.equal(r.options.length, 3, 'at most three options are kept');
  assert.equal(r.options[0].award, 'MOST WORDS BEFORE HELLO');
  // v4-pro peak: 1.32 per million input (cache hits charged at the miss price: the hit price is not published) + 3.96 output
  assert.ok(Math.abs(r.usd - (3000 * 1.32 + 100 * 3.96) / 1e6) < 1e-12);
  assert.ok(Math.abs(deepseekCost({ prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 2000, completion_tokens: 100 }, 'deepseek-flash') - (1000 * 0.006 + 2000 * 0.30 + 100 * 1.20) / 1e6) < 1e-12);
  assert.ok(deepseekCost({ prompt_tokens: 500, completion_tokens: 50 }) > 0, 'without the cache split every prompt token counts as a miss');
});

test('by default the model is asked for three clerk lines only, and told not to describe the page beyond the finding', async () => {
  let sent;
  const fetchImpl = async (u, o) => { sent = JSON.parse(o.body); return new Response(JSON.stringify({
    choices: [{ message: { content: '{"options":["It answered 500. The page should have stayed in bed.","b","c"]}' } }], usage: {} }), { status: 200 }); };
  const r = await askClerk({ reason: 'broken_page', say: 's', evidence: {}, title: 't' }, { connection: 'ds', fetchImpl });
  const sys = sent.messages[0].content;
  assert.match(sys, /\{"options":\["\.\.\.","\.\.\.","\.\.\."\]\}/);
  assert.doesNotMatch(sys, /award/i);
  assert.match(sys, /Say nothing about how the page behaves beyond what the finding says/);
  assert.equal(r.options[0].clerk, 'It answered 500. The page should have stayed in bed.');
});

test('a model timeout is treated like no credit, but only for 10 minutes', async () => {
  let t = 1_800_000_000_000, asked = 0;
  const ask = async () => { asked++; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, ask, now: () => t });
  await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  t += 9 * 60000;
  const b = await finish(shop, (await shop.inspect('https://a.example/', 'b')).body.id);
  assert.equal(asked, 1); assert.ok(!b.steps.some(s => /Engrav/.test(s.label)));
  t += 2 * 60000;
  await finish(shop, (await shop.inspect('https://a.example/', 'c')).body.id);
  assert.equal(asked, 2);
});

test('header description has names and shapes, never values', () => {
  const h = { host: 'secret-host.example', 'x-forwarded-for': '198.51.100.7, 10.0.0.9', 'fly-client-ip': '10.0.0.9', 'x-real-ip': '203.0.113.5', authorization: 'Bearer abc', 'x-sprite-name': 'participationtrophy' };
  const d = describeHeaders(h, '10.0.0.9');
  assert.deepEqual(d.names, ['authorization', 'fly-client-ip', 'host', 'x-forwarded-for', 'x-real-ip', 'x-sprite-name']);
  assert.deepEqual(d.address, {
    'fly-client-ip': { entries: 'one', anyEqualsSocket: true },
    'x-forwarded-for': { entries: 'several', anyEqualsSocket: true },
    'x-real-ip': { entries: 'one', anyEqualsSocket: false },
  });
  const text = JSON.stringify(d);
  for (const v of ['198.51.100.7', '10.0.0.9', '203.0.113.5', 'abc', 'secret-host', 'participationtrophy']) assert.ok(!text.includes(v), v);
});

test('a slow finding on a sleeping host gets the wake-it fix, an ordinary slow page the usual one', async () => {
  const a = setup({ page: { asleep: 'Service waking up', firstContentMs: null } });
  const ja = await finish(a.shop, (await a.shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(ja.trophy.reason, 'slow');
  assert.equal(ja.fix, 'Wake it before judging, or pay for a host that stays up.');
  const b = setup({ page: { firstContentMs: 9000 } });
  const jb = await finish(b.shop, (await b.shop.inspect('https://a.example/', 'b')).body.id);
  assert.equal(jb.trophy.reason, 'slow');
  assert.equal(jb.fix, FIX.slow);
});

// ---- Pinecone: closest loss, with word overlap when it has no answer ----
const flopList = flops.flops || flops;
function fakeMatcher(answer) {
  const calls = [];
  return { calls, closest: async (q, o) => { calls.push({ q, o }); return typeof answer === 'function' ? answer(o) : answer; } };
}

test('Pinecone picks the closest loss among losses with the same reason, and the proof says so', async () => {
  const pool = flopList.filter(f => f.reason === 'too_much_to_read');
  const plain = setup({ page: { wordsFirstScreen: 300 } });
  const byWords = (await finish(plain.shop, (await plain.shop.inspect('https://a.example/', 'a')).body.id)).trophy.flop.id;
  const other = pool.find(f => f.id !== byWords) || pool[0];
  const m = fakeMatcher({ id: other.id, score: 0.8 });
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, matcher: m });
  const j = await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(j.trophy.flop.id, other.id);
  assert.deepEqual(m.calls[0].o, { reasons: ['too_much_to_read'] });
  assert.match(m.calls[0].q.finding, /words/i);
  const p = shop.proof();
  assert.equal(p.closestLossBy, 'Pinecone');
  assert.deepEqual(p.closestLossCounts, { pineconeAnswered: 1, fellBackToWordOverlap: 0 });
});

test('the shared pool reason is what Pinecone is asked for', async () => {
  const m = fakeMatcher(null);
  const { shop } = setup({ page: { title: 'Vite App', meta: { settled: true, ogImage: '/og.png' } }, matcher: m });
  const j = await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(j.trophy.reason, 'default_title');
  assert.deepEqual(m.calls[0].o, { reasons: ['wrong_first_impression'] });
});

test('with no answer from Pinecone word overlap decides, the proof says so, and counts survive a restart', async () => {
  const plain = setup({ page: { wordsFirstScreen: 300 } });
  const byWords = (await finish(plain.shop, (await plain.shop.inspect('https://a.example/', 'a')).body.id)).trophy.flop.id;
  const { shop, dataDir } = setup({ page: { wordsFirstScreen: 300 }, matcher: fakeMatcher(null) });
  const j = await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(j.trophy.flop.id, byWords);
  assert.equal(shop.proof().closestLossBy, 'word overlap');
  shop.close();
  const again = createShop({ driver: { kind: 'fake' }, github: async () => ({ status: 404 }), dataDir, flops, matcher: fakeMatcher(null) });
  assert.deepEqual(again.proof().closestLossCounts, { pineconeAnswered: 0, fellBackToWordOverlap: 1 });
  again.close();
});

test('without Pinecone the proof has no Pinecone counts; a clean page never asks it', async () => {
  const { shop } = setup({ page: { wordsFirstScreen: 300 } });
  await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(shop.proof().closestLossCounts, null);
  const m = fakeMatcher({ id: 'x', score: 1 });
  const c = setup({ matcher: m });
  await finish(c.shop, (await c.shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(m.calls.length, 0);
});

test('engravingBy is true to the state the shop is in', async () => {
  assert.equal(setup().shop.proof().engravingBy, 'written lines');
  let t = 1_800_000_000_000;
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, now: () => t, ask: async () => { throw Object.assign(new Error('no'), { status: 403 }); } });
  assert.equal(shop.proof().engravingBy, 'a language model');
  await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  assert.equal(shop.proof().engravingBy, 'written lines');
  t += 31 * 60000;
  assert.equal(shop.proof().engravingBy, 'a language model');
});

test('a model whose key is refused (401) is left alone like one with no credit', async () => {
  let asked = 0;
  const { shop } = setup({ page: { wordsFirstScreen: 300 }, ask: async () => { asked++; throw Object.assign(new Error('model answered 401'), { status: 401 }); } });
  await finish(shop, (await shop.inspect('https://a.example/', 'a')).body.id);
  await finish(shop, (await shop.inspect('https://a.example/', 'b')).body.id);
  assert.equal(asked, 1);
  assert.equal(shop.proof().engravingBy, 'written lines');
});

test('the served night note takes each link from mine.json by name, falling back to the stored one', async () => {
  const { withCurrentLinks } = await import('../src/nightly.mjs');
  const night = { at: 1, line: 'Visited 2 of my own projects. Nothing to engrave.', visits: [{ name: 'Participation Trophy', url: 'https://old.example/' }, { name: 'Gone', url: 'https://gone.example/' }] };
  const mine = [{ name: 'Participation Trophy', url: 'https://participationtrophy.fly.dev/' }];
  const out = withCurrentLinks(night, mine);
  assert.deepEqual(out.visits.map(v => v.url), ['https://participationtrophy.fly.dev/', 'https://gone.example/']);
  assert.equal(night.visits[0].url, 'https://old.example/', 'the stored note is not changed');
  assert.equal(withCurrentLinks(null, mine), null);
});
