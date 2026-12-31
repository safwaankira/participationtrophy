// The closest loss, found by Pinecone through the Sprites connector. The shop holds no key:
// it posts to the gateway inside the Sprite and the platform attaches the credential.
// Everything here is best effort: any error, timeout or odd answer is null and the shop falls
// back to word overlap. After a failure Pinecone is left alone for OFF_MS.
export const INDEX = 'participationtrophy';
export const NAMESPACE = 'flops';
export const API_VERSION = '2025-10';
export const OFF_MS = 5 * 60000;
// The visitor's page text sent for embedding: title, first 1200 characters, the finding.
export const TEXT_CHARS = 1200;

/** One line of text for the embedder. Accepts a string or {title, text, finding}. */
export function queryText(q) {
  if (typeof q === 'string') return q.replace(/\s+/g, ' ').trim().slice(0, TEXT_CHARS + 300);
  const o = q || {};
  return [o.title, String(o.text || '').replace(/\s+/g, ' ').trim().slice(0, TEXT_CHARS), o.finding]
    .map(s => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, TEXT_CHARS + 300);
}

/** What is embedded for one flop when the index is loaded. */
export const flopText = f => [f.what, f.why, f.rule, f.contest].filter(Boolean).join(' ');

/**
 * base: the connector's gateway URL (http://sprite.internal/v1/gateway/pinecone/<id>).
 * flops: data/flops.json (object or array). Returns {closest, stats}.
 * closest(text, {reasons}) → {id, score} or null. reasons: array of reasons to filter on.
 */
export function createMatcher({ base, flops, fetch: fetchImpl = globalThis.fetch, timeoutMs = 2500, now = Date.now, index = INDEX, namespace = NAMESPACE }) {
  const list = Array.isArray(flops) ? flops : flops?.flops || [];
  const byId = new Map(list.map(f => [f.id, f]));
  const url = `${String(base || '').replace(/\/+$/, '')}/indexes/${encodeURIComponent(index)}/records/namespaces/${encodeURIComponent(namespace)}/search`;
  const counts = { asked: 0, answered: 0, fallbacks: 0, errors: 0, ignored: 0, skippedWhileOff: 0 };
  let offUntil = 0, lastError = null;

  async function closest(text, { reasons } = {}) {
    counts.asked++;
    if (!base) { counts.fallbacks++; return null; }
    if (now() < offUntil) { counts.skippedWhileOff++; counts.fallbacks++; return null; }
    const inputs = queryText(text);
    if (!inputs) { counts.fallbacks++; return null; }
    const want = Array.isArray(reasons) ? reasons.filter(r => typeof r === 'string' && r) : null;
    const query = { inputs: { text: inputs }, top_k: 1 };
    if (want && want.length) query.filter = { reason: { $in: want } };
    try {
      const r = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-pinecone-api-version': API_VERSION },
        body: JSON.stringify({ query, fields: ['reason'] }),
      });
      if (!r.ok) { await r.body?.cancel?.().catch(() => {}); throw Object.assign(new Error(`pinecone answered ${r.status}`), { status: r.status }); }
      const j = await r.json();
      const hit = j?.result?.hits?.[0];
      if (!hit) { counts.fallbacks++; return null; } // a real answer with nothing in it: not a failure
      const f = byId.get(hit._id ?? hit.id);
      const score = Number(hit._score ?? hit.score);
      // Only ids that are really in the book, with the reason that was asked for, count.
      if (!f || !Number.isFinite(score) || (want && want.length && !want.includes(f.reason))) { counts.ignored++; counts.fallbacks++; return null; }
      counts.answered++;
      return { id: f.id, score };
    } catch (e) {
      counts.errors++; counts.fallbacks++;
      lastError = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : (e?.status ? `status ${e.status}` : 'error');
      offUntil = now() + OFF_MS;
      return null;
    }
  }

  return { closest, stats: () => ({ ...counts, offUntil: offUntil > now() ? offUntil : null, lastError }) };
}
