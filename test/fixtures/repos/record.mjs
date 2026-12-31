// Records the GitHub API answers checkRepo reads, trimmed to the fields it uses.
// Run by hand only (never from tests): node test/fixtures/repos/record.mjs owner/repo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [full] = process.argv.slice(2);
const api = p => { try { return { status: 200, body: JSON.parse(execFileSync('gh', ['api', p], { encoding: 'utf8', maxBuffer: 1 << 24 })) }; } catch { return { status: 404, body: null }; } };
const base = `/repos/${full}`;
const meta = api(base);
const m = meta.body;
const out = {
  recorded: new Date().toISOString().slice(0, 10),
  [base]: { status: meta.status, body: m && { fork: m.fork, homepage: m.homepage, default_branch: m.default_branch, private: m.private } },
};
const r = api(`${base}/readme`);
out[`${base}/readme`] = { status: r.status, body: r.body && { content: r.body.content, encoding: r.body.encoding } };
const tp = `${base}/git/trees/${encodeURIComponent(m.default_branch)}?recursive=1`;
const t = api(tp);
out[tp] = { status: t.status, body: t.body && { tree: t.body.tree.map(x => ({ path: x.path })) } };
for (let page = 1; page <= 3; page++) {
  const cp = `${base}/commits?per_page=100&page=${page}`;
  const c = api(cp);
  out[cp] = { status: c.status, body: c.body && c.body.map(x => ({ commit: { author: { date: x.commit.author.date }, committer: { date: x.commit.committer.date } } })) };
  if (!c.body || c.body.length < 100) break;
}
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), full.replace('/', '__') + '.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
console.log(file, fs.statSync(file).size);
