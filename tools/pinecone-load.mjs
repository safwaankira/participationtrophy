// Loads every flop into the Pinecone index `participationtrophy`. Runs INSIDE the Sprite
// `participationtrophy` (the only place the connector works). No key: the gateway adds it.
//   PINECONE_BASE=http://sprite.internal/v1/gateway/pinecone/<id> node tools/pinecone-load.mjs [data/flops.json]
// Idempotent: creates the index only if it is missing, upserts by flop id, removes ids that
// left the book, then prints counts. Touches no other index.
import fs from 'node:fs';
import path from 'node:path';
import { INDEX, NAMESPACE, API_VERSION, flopText } from '../src/pinecone.mjs';

const base = String(process.env.PINECONE_BASE || '').replace(/\/+$/, '');
if (!/^http:\/\/sprite\.internal\/v1\/gateway\/pinecone\/[\w-]+$/.test(base)) { console.error('Set PINECONE_BASE to the gateway URL from `sprite-env connectors find pinecone`.'); process.exit(2); }
const file = process.argv[2] || path.join(import.meta.dirname, '..', 'data', 'flops.json');
const flops = JSON.parse(fs.readFileSync(file, 'utf8')).flops;
const MODEL = 'llama-text-embed-v2';

async function call(method, p, body, { ndjson = false } = {}) {
  const headers = { accept: 'application/json', 'x-pinecone-api-version': API_VERSION };
  if (body !== undefined) headers['content-type'] = ndjson ? 'application/x-ndjson' : 'application/json';
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : ndjson ? body : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const t = await r.text();
  let j = null; try { j = t ? JSON.parse(t) : null; } catch { /* not json */ }
  return { status: r.status, body: j, text: t.slice(0, 400) };
}
const ix = `/indexes/${INDEX}`;

// 1. The index: only ours, by exact name.
const listed = await call('GET', '/indexes');
if (listed.status !== 200) { console.error('could not list indexes', listed.status, listed.text); process.exit(1); }
const names = (listed.body?.indexes || []).map(i => i.name);
console.log(`indexes in the project: ${names.length}; ours present: ${names.includes(INDEX)}`);
if (!names.includes(INDEX)) {
  const c = await call('POST', '/indexes/create-for-model', { name: INDEX, cloud: 'aws', region: 'us-east-1', embed: { model: MODEL, field_map: { text: 'text' } }, deletion_protection: 'disabled', tags: { project: 'participationtrophy' } });
  if (c.status !== 201 && c.status !== 200) { console.error('create refused', c.status, c.text); process.exit(1); }
  console.log('created index', INDEX, 'model', MODEL);
}
let d;
for (let i = 0; i < 60; i++) {
  d = await call('GET', ix);
  if (d.status === 200 && d.body?.status?.ready) break;
  await new Promise(r => setTimeout(r, 2000));
}
if (!d?.body?.status?.ready) { console.error('index not ready', d?.status, d?.text); process.exit(1); }
if (d.body.embed?.model !== MODEL) { console.error('index exists without the expected hosted model', d.body.embed?.model); process.exit(1); }
console.log(`index ready: ${d.body.spec?.serverless ? `serverless ${d.body.spec.serverless.cloud}/${d.body.spec.serverless.region}` : JSON.stringify(d.body.spec)}, dimension ${d.body.dimension}, metric ${d.body.metric}`);

// 2. Upsert every flop (same id each run, so a rerun overwrites).
const rows = flops.map(f => ({ _id: f.id, text: flopText(f), flop_id: f.id, reason: f.reason, topper: f.topper || '', award: f.award || '' }));
for (let i = 0; i < rows.length; i += 90) {
  const u = await call('POST', `${ix}/records/namespaces/${NAMESPACE}/upsert`, rows.slice(i, i + 90).map(r => JSON.stringify(r)).join('\n'), { ndjson: true });
  if (u.status >= 300) { console.error('upsert refused', u.status, u.text); process.exit(1); }
}
console.log(`upserted ${rows.length} flops into namespace ${NAMESPACE}`);

// 3. Ids that are no longer in the book are removed, so the index never answers with them.
const keep = new Set(flops.map(f => f.id));
const extra = [];
let token = null;
do {
  const l = await call('GET', `${ix}/vectors/list?namespace=${NAMESPACE}&limit=100${token ? `&paginationToken=${encodeURIComponent(token)}` : ''}`);
  if (l.status !== 200) { console.log('could not list ids, skipped removing old ones:', l.status); break; }
  for (const v of l.body?.vectors || []) if (!keep.has(v.id)) extra.push(v.id);
  token = l.body?.pagination?.next || null;
} while (token);
if (extra.length) {
  const del = await call('POST', `${ix}/vectors/delete`, { ids: extra, namespace: NAMESPACE });
  console.log(`removed ${extra.length} old ids: status ${del.status}`);
} else console.log('removed 0 old ids');

// 4. Counts (stats lag a few seconds behind writes).
for (let i = 0; i < 15; i++) {
  const s = await call('POST', `${ix}/describe_index_stats`, {});
  const n = s.body?.namespaces?.[NAMESPACE]?.vectorCount ?? s.body?.namespaces?.[NAMESPACE]?.recordCount;
  if (n === rows.length || i === 14) { console.log(`index count in ${NAMESPACE}: ${n} (book has ${rows.length}); total ${s.body?.totalVectorCount}`); break; }
  await new Promise(r => setTimeout(r, 2000));
}
